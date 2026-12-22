/*
 * NQ Chopper simulation.
 *
 * Pure, deterministic game logic shared by the browser client and Node tests,
 * and run in lockstep on both peers of an online match. No DOM, no sound, no
 * Math.random: all randomness comes from the seeded generator in the state,
 * and only IEEE-exact operations (sqrt, basic arithmetic) decide gameplay so
 * two browsers produce identical states from identical inputs.
 *
 * Cosmetic output (particles, floating text, sounds) is emitted as `state.fx`
 * events each step for the client to render.
 */
(function (root, factory) {
    if (typeof module === 'object' && module.exports) module.exports = factory();
    else root.NQSim = factory();
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
    'use strict';

    const WORLD_WIDTH = 3600, GROUND_Y = 380, MAX_CARRY = 4, MAX_BOMBS = 5, GRAVITY = 0.25;
    const MAX_ALLIES = 12;
    // Command phase: from this wave the fight turns into a ground war. Smashing the enemy base wins the
    // wave, armies grow, there are fewer hostages, and bunkers matter more.
    const COMMAND_WAVE = 7;
    const commandPhase = s => s.mode !== 'versus' && s.wave >= COMMAND_WAVE;
    // The computer's army quota this wave; the player's troop limit matches it so both sides field the same numbers
    function aiQuota(s) {
        const tank = commandPhase(s) ? 8 + (s.wave - COMMAND_WAVE) * 2 : Math.round((3 + s.wave * 2) * Math.min(1.6, threat(s)));
        const soldier = s.wave >= 2 ? Math.min(commandPhase(s) ? 16 : 8, 1 + s.wave) : 0;
        const rpg = s.wave >= ENEMY_TECH.rpg ? Math.min(4, s.wave - ENEMY_TECH.rpg + 1) : 0;
        const drone = s.wave >= ENEMY_TECH.drone ? Math.min(4, s.wave - ENEMY_TECH.drone + 1) : 0;
        return { tank, soldier, rpg, drone, total: tank + soldier + rpg + drone };
    }
    const allyCap = s => Math.max(MAX_ALLIES + (commandPhase(s) ? Math.min(12, (s.wave - COMMAND_WAVE + 1) * 3) : 0), s.mode === 'versus' ? 0 : aiQuota(s).total);
    // Veteran troops: in the command phase your units scale with the threat so a ground war is winnable
    const veteran = s => commandPhase(s) ? Math.sqrt(threat(s)) * 1.2 : 1;
    const AI_COMMAND_INCOME = 0.4; // the enemy war chest grows slower once it is a ground war
    const TERRITORY = { every: 600, pay: [0, 10, 15, 20, 26] }; // held bunkers pay their owner every 10 s
    const GARRISON_CAP = { player: 3, ai: 2 };
    const aiGarrisonCap = s => s.wave >= 6 ? 3 : GARRISON_CAP.ai;
    const GARRISON_RANGE = 170;
    const PICKUPS = { health: { amount: 35, color: '#f55' }, bombs: { amount: MAX_BOMBS, color: '#f90' }, credits: { amount: 60, color: '#8f8' }, supply: { amount: 150, color: '#fd4' } };
    // From wave 2 a supply crate parachutes into no man's land: a chopper that grabs it is repaired, rearmed and paid; enemy troops who reach it first seize it
    const SUPPLY = { wave: 2, every: 2400, fall: 0.7, life: 1800 };
    const BOSS_EVERY = 3;
    const SOLO_SPARES = 2, SOLO_MAX_SPARES = 4; // solo: spare choppers, plus one per gunship wave cleared
    const HUT_HP = [100, 240, 320, 440, 560];
    const FORT = { max: 4, cost: [0, 150, 250, 400, 600] }; // buy a held house up a level: bunker, AA gun, fortress, citadel
    const FORT_CODES = [0, 1, 2, 3, 4, 5, 6, 7].map(i => 'fort' + i);
    const BUNKER_BONUS = 250; // wave-clear points per bunker held
    // From wave 3 enemy supply trucks run from the base to the enemy's front-line bunker: each one
    // delivered funds the enemy and patches the bunker; each one destroyed pays a bounty
    const CONVOY = { wave: 3, every: 1500, max: 2, width: 30, height: 18, speed: 0.9, health: 60, cash: 140, repair: 80, pts: 300, bounty: 80 };
    // Fortresses and citadels lob mortar rounds at enemy ground units; any held bunker patches up nearby friendly troops
    const MORTAR = { level: 3, range: 420, reload: [0, 0, 0, 200, 140], flight: 60, dmg: 70, radius: 44 };
    const FIELD_HOSPITAL = { range: 90, every: 30, heal: 2 };
    const BUNKER_TROOPS = [0, 1200, 900, 700, 540]; // frames between free soldiers from a held bunker (level 1, level 2 with AA) // house, bunker, bunker with AA gun; a bomb does 60
    const AAM = { max: 4, dmg: 150, speed: 6.5, range: 700, cooldown: 30, life: 150 }; // air-to-air missiles
    const BARRAGE = { min: 2, cooldown: 480, range: 760 }; // fire every missile at once, each locked on a different target
    const WOUND_FRAMES = 3600;
    const COAX = { range: 140, rate: 25, dmg: 6 };         // AI tank coaxial MG vs low/landed choppers in front
    const HOSTAGE_ESCAPE = 2700;                          // frames blocked by an enemy-held hut before hostages flee on foot
    const BASE_SAFE = 400;                                // kills near your own base pay nothing (anti-camping)
    const AIRSTRIKE = { cost: 250, cooldown: 900, bombs: 6, speed: 7 };
    const AA = { width: 26, height: 16, health: 90, range: 300, fireRate: 80, dmg: 16 };
    const MAX_TROOPS = 4;        // soldiers a chopper can carry for paradrops
    const LOAD_RANGE = 90;       // how close a landed chopper must be to load soldiers
    const UNITS = {
        soldier: { name: 'SOLDIER', cost: 50, width: 8, height: 20, speed: 1.1, health: 24, range: 130, fireRate: 45, dmg: 8 },
        tank:    { name: 'TANK',    cost: 200, width: 26, height: 22, speed: 0.8, health: 120, range: 210, fireRate: 95, dmg: 35 },
        // Unlocked through the troop tech tree
        rpg:     { name: 'ROCKET TEAM', cost: 90, width: 8, height: 20, speed: 0.9, health: 28, range: 230, fireRate: 120, dmg: 48, tech: 'rockets' },
        drone:   { name: 'DRONE', cost: 150, width: 16, height: 8, speed: 1.6, health: 45, range: 190, fireRate: 36, dmg: 9, tech: 'drones', alt: 120 }
    };
    const UPGRADES = {
        // perks: what a level adds that's new (not just bigger numbers), keyed by the level that grants it
        gun:   { name: 'GUNS',  costs: [150, 250, 400, 600], cooldown: [9, 7, 5, 4, 4], dmg: [35, 42, 50, 60, 70], perks: { 4: 'PIERCING ROUNDS' } },  // L4 bullets punch through one target
        armor: { name: 'ARMOR', costs: [150, 250, 400, 550], bonus: 40, perks: { 4: 'DEFLECTOR' } },  // L4 longer grace after a hit
        missiles: { name: 'MISSILES', costs: [200, 300, 450, 600, 750], bonus: 2, perks: { 5: 'AUTO-LOADER' } },  // L5 reloads in the field   // +2 missiles in the rack per level
        flares: { name: 'FLARES', costs: [150, 250, 350, 500], bonus: 2, perks: { 4: 'CHAFF' } },  // L4 flares also spoof rockets          // auto-decoy homing missiles
        engine: { name: 'ENGINE', costs: [200, 350, 500], bonus: 0.4 },       // top speed
        bay: { name: 'BOMB BAY', costs: [200, 350, 500], bonus: 2 },          // bomb capacity
        repair: { name: 'AUTO-REPAIR', costs: [250, 400, 600], every: [0, 120, 60, 30] }, // hull per N frames
        winch: { name: 'RESCUE WINCH', costs: [250, 400], reach: [0, 70, 130] },     // hover low to winch hostages aboard
        warhead: { name: 'WARHEADS', costs: [250, 400, 600], dmg: [1, 1.25, 1.5, 1.6], splash: [0, 55, 75, 85], perks: { 1: 'SPLASH', 2: 'SEEKER', 3: 'CLUSTER' } },   // missiles hit harder and blast nearby enemies
        plating: { name: 'REACTIVE ARMOR', costs: [200, 350], cut: [0, 0.35, 0.6] },  // less damage from rockets and drone fire
        jammer: { name: 'DRONE JAMMER', costs: [300, 450], range: [0, 220, 360] },   // hostile drones in range can't fire and short out
        // Troop tech tree: TRAINING -> ROCKET TEAMS -> DRONE CORPS
        training: { name: 'TRAINING', costs: [150, 300, 500], bonus: 0.25 },                 // +25% troop health and damage per level
        rockets: { name: 'ROCKET TEAMS', costs: [250], requires: 'training' },          // unlocks rocket-launcher infantry
        drones: { name: 'DRONE CORPS', costs: [400, 500], requires: 'rockets' },          // unlocks drones; level 2 arms them with missiles
        medics: { name: 'FIELD MEDICS', costs: [200, 350], requires: 'training', every: [0, 60, 30] },  // troops heal 1 hp every N frames
        heavy: { name: 'HEAVY ARMOUR', costs: [250, 400], requires: 'medics', bonus: 0.3, range: 20 },  // tanks +30% health and +20 range per level
        logistics: { name: 'LOGISTICS', costs: [200, 350], requires: 'training', discount: [0, 0.15, 0.3] },  // troops cost less
        reserves: { name: 'RESERVES', costs: [300, 450], requires: 'logistics', every: [0, 1200, 720] }      // a free soldier deploys every N frames
    };
    const PROMOTE = { at: [2, 5, 10], boost: 1.2, names: ['CORPORAL', 'SERGEANT', 'HERO'] };
    const ENEMY_TECH = { rpg: 5, drone: 8 }; // waves the enemy starts fielding each tech unit
    const TECH_TREE = [
        { id: 'training', unlocks: null, row: 0, desc: '+25% troop health and damage per level' },
        { id: 'rockets', unlocks: 'rpg', row: 0, desc: 'Rocket teams: anti-tank, can hit aircraft' },
        { id: 'drones', unlocks: 'drone', row: 0, desc: 'Armed drones; level 2 adds missiles' },
        { id: 'medics', unlocks: null, row: 1, desc: 'Troops heal in the field; level 2 heals twice as fast' },
        { id: 'heavy', unlocks: null, row: 1, desc: 'Tanks +30% health and longer range per level' },
        { id: 'logistics', unlocks: null, row: 2, desc: 'All troops 15% cheaper per level' },
        { id: 'reserves', unlocks: null, row: 2, desc: 'A free soldier joins every 20 s (12 s at level 2)' }
    ];
    const AI = -1; // team id of the computer opponent in solo mode
    const BOOST = { max: 100, drain: 1.1, regen: 0.3, regenDelay: 45, speedMul: 2.1 };
    // Threat multiplier: waves get tougher on a curve, not just by adding a tank
    const threat = s => 1 + Math.max(0, s.wave - 1) * 0.18 + Math.max(0, s.wave - 5) * 0.07;
    // Only accept known shop codes (inputs come from the network in online play)
    const BUY_CODES = ['soldier', 'tank', 'gun', 'armor', 'strike', 'rally', 'troops', 'engine', 'bay', 'repair', 'flares', 'aam', 'missiles', 'barrage', 'winch', 'warhead', 'plating', 'jammer', 'training', 'rockets', 'drones', 'medics', 'heavy', 'logistics', 'reserves', 'rpg', 'drone'].concat(FORT_CODES);
    const has = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);

    // ---------------------------------------------------------------------
    // Deterministic helpers
    // ---------------------------------------------------------------------
    function rnd(s) {
        s.rs = (s.rs + 0x6D2B79F5) | 0;
        let t = Math.imul(s.rs ^ (s.rs >>> 15), 1 | s.rs);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
    const rand = (s, a, b) => a + rnd(s) * (b - a);
    const pick = (s, arr) => arr[Math.floor(rnd(s) * arr.length)];
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const sign = v => (v < 0 ? -1 : 1);
    const dist = (dx, dy) => Math.sqrt(dx * dx + dy * dy);
    function overlap(a, b) {
        return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
    }
    const cx = o => o.x + o.width / 2, cy = o => o.y + o.height / 2;
    // Deterministic triangle wave in [-1, 1] with the given period (replaces Math.sin for gameplay).
    const tri = (t, period) => { const p = ((t % period) + period) % period / period; return p < 0.5 ? p * 4 - 1 : 3 - p * 4; };

    // Cosmetic events for the client
    const fx = (s, ev) => { s.fx.push(ev); };
    const snd = (s, name, x, team) => fx(s, { t: 'snd', name, x, team });
    const text = (s, x, y, msg, color, big) => fx(s, { t: 'txt', x, y, msg, color: color || '#fff', big: !!big });
    const parts = (s, x, y, n, o) => fx(s, { t: 'p', x, y, n, o });
    const explosion = (s, x, y, big) => fx(s, { t: 'x', x, y, big: !!big });

    // ---------------------------------------------------------------------
    // Construction
    // ---------------------------------------------------------------------
    function makeBase(team, side) {
        return side === 1
            ? { team, x: 20, y: GROUND_Y - 40, width: 110, height: 40, maxHealth: 1, health: 1, destroyed: false }
            : { team, x: WORLD_WIDTH - 140, y: GROUND_Y - 50, width: 120, height: 50, maxHealth: 1, health: 1, destroyed: false };
    }
    function makePlayer(id, side, name) {
        return { id, team: id, side, name: name || ('P' + (id + 1)), x: 60, y: 200, width: 60, height: 24, vx: 0, vy: 0, dir: side,
            speed: 3.4, carrying: 0, maxHealth: 100, health: 100, bombs: MAX_BOMBS, maxBombs: MAX_BOMBS, invuln: 0, landed: false, fireCooldown: 0, tilt: 0, spin: 0,
            alive: true, respawn: 0, deaths: 0, score: 0, credits: 0, rescued: 0, lost: 0,
            aam: AAM.max, aamCooldown: 0, barrageCooldown: 0, flares: 0, upgrades: { gun: 0, armor: 0, engine: 0, bay: 0, repair: 0, flares: 0, missiles: 0, winch: 0, warhead: 0, plating: 0, jammer: 0, training: 0, rockets: 0, drones: 0, medics: 0, heavy: 0, logistics: 0, reserves: 0 }, combo: 0, comboTimer: 0, rally: null, strikeCooldown: 0, troops: 0, boost: BOOST.max, boosting: false, boostIdle: 0,
            // Per-run combat ledger for the debrief (integers only; gameplay never reads it)
            stats: { tanks: 0, aa: 0, soldiers: 0, helis: 0, bosses: 0, fullLoads: 0, perfectWaves: 0, maxCombo: 0, strikes: 0, troopsDropped: 0, unitsBought: 0, balloons: 0, dmgTaken: 0 } };
    }
    function makeTank(s, team, x, vx) {
        const def = UNITS.tank;
        // From wave 4 a growing share of enemy armour is heavy: tougher, harder-hitting, slower
        const heavy = team === AI && s.wave >= 4 && rnd(s) < Math.min(0.5, (s.wave - 3) * 0.12);
        if (heavy) vx = vx * 0.7;
        const hp = team === AI ? Math.round((30 + s.wave * 6) * threat(s) * (heavy ? 2.5 : 1)) : Math.round(def.health * veteran(s));
        return { team, type: 'tank', x, y: GROUND_Y - def.height, width: def.width, height: def.height, vx: vx || 0, dir: vx ? sign(vx) : 1,
            speed: def.speed, health: hp, maxHealth: hp, range: def.range, fireTimer: rand(s, 60, 160), angle: -Math.PI / 2, anim: 0, moving: true, ai: team === AI, coaxTimer: COAX.rate, heavy, vet: team === AI ? 1 : veteran(s) };
    }
    function makeAA(s, x) {
        return { team: AI, type: 'aa', x, y: GROUND_Y - AA.height, width: AA.width, height: AA.height, vx: 0, dir: -1, speed: 0,
            health: AA.health, maxHealth: AA.health, range: AA.range, fireTimer: rand(s, 30, 90), angle: -Math.PI / 2, anim: 0, moving: false, ai: true, fixed: true };
    }
    function makeTruck(s, x) {
        const hp = Math.round(CONVOY.health * threat(s));
        return { team: AI, type: 'truck', x, y: GROUND_Y - CONVOY.height, width: CONVOY.width, height: CONVOY.height, vx: -CONVOY.speed, dir: -1, speed: CONVOY.speed,
            health: hp, maxHealth: hp, range: 0, fireTimer: 1e9, angle: 0, anim: 0, moving: true, ai: true };
    }
    // The enemy-held bunker closest to the player's side
    const frontBunker = s => s.huts.reduce((best, h) => !h.ruined && h.level >= 1 && h.garrison && h.garrison.team === AI && (!best || h.x < best.x) ? h : best, null);
    function makeSoldier(s, team, x, dir) {
        const def = UNITS.soldier;
        const hp = team === AI ? def.health : Math.round(def.health * veteran(s));
        return { team, type: 'soldier', x, y: GROUND_Y - def.height, width: def.width, height: def.height, vx: 0, dir, vet: team === AI ? 1 : veteran(s),
            speed: def.speed * rand(s, 0.9, 1.1), health: hp, maxHealth: hp, range: def.range, fireTimer: rand(s, 10, def.fireRate), angle: 0, anim: 0, moving: true, ai: false };
    }

    function createGame(opts) {
        opts = opts || {};
        const mode = opts.mode === 'versus' ? 'versus' : opts.mode === 'coop' ? 'coop' : 'solo';
        const s = {
            mode, seed: opts.seed | 0, rs: opts.seed | 0, frame: 0,
            status: 'playing', statusTimer: 0, winner: null, endReason: '',
            wave: 0, waveRescued: 0, waveLost: 0, waveBonus: 0, waveBunkers: 0, waveAssault: false,
            players: [], bases: [], hostages: [], huts: [], units: [], bullets: [], shells: [], bombs: [], pickups: [], strikes: [], paras: [],
            ai: { team: AI, x: 0, y: 120, width: 60, height: 24, vx: 0, vy: 0, dir: -1, speed: 2, shootCooldown: 0, maxHealth: 150, health: 150, alive: false, respawn: 0, tilt: 0, patrolDir: -1, boss: false, burst: 0, mode: 0, modeTimer: 0, repaired: false, evadeDir: 1, lastEvade: -999 },
            tankSpawnTimer: 0, soldierSpawnTimer: 0, hostageTimer: 0, lives: 0, aiCredits: 0, aiSpent: 0, aiThink: 0, convoyTimer: CONVOY.every, supplyTimer: SUPPLY.every, balloons: [], fx: []
        };
        const names = opts.names || [];
        s.players.push(makePlayer(0, 1, names[0]));
        s.bases.push(makeBase(0, 1));
        if (mode === 'versus') {
            s.players.push(makePlayer(1, -1, names[1]));
            s.bases.push(makeBase(1, -1));
            s.bases.forEach(b => { b.maxHealth = b.health = 1500; });
            s.players.forEach(p => { p.credits = 300; });
            setupVersus(s);
        } else if (mode === 'coop') {
            // Two pilots, one base, shared pool of lives against the AI waves
            s.players.push(makePlayer(1, 1, names[1]));
            s.bases.push(makeBase(AI, -1));
            s.players.forEach(p => { p.credits = 100; });
            s.lives = 4;
            setupWave(s, 1);
        } else {
            s.bases.push(makeBase(AI, -1));
            s.players[0].credits = 100;
            s.lives = SOLO_SPARES;
            setupWave(s, 1);
        }
        return s;
    }

    function resetPlayer(s, p) {
        const b = ownBase(s, p.team);
        p.x = b.x + b.width / 2 - p.width / 2;
        p.y = GROUND_Y - p.height;
        p.vx = 0; p.vy = 0; p.dir = p.side; p.carrying = 0;
        p.health = p.maxHealth; p.bombs = p.maxBombs; p.aam = aamMax(p); p.aamCooldown = 0; p.flares = p.upgrades.flares * UPGRADES.flares.bonus;
        p.invuln = 0; p.landed = true; p.fireCooldown = 0; p.tilt = 0; p.spin = 0; p.alive = true; p.respawn = 0;
    }
    function spawnHostageGroup(s, gx) {
        s.huts.push({ x: gx, w: 54, h: 36, garrison: null, fireTimer: 0, warnTimer: 0, balloonTimer: 0, level: 0, hp: HUT_HP[0], ruined: false, aaTimer: 60, troopTimer: BUNKER_TROOPS[1] });
        const count = 3 + Math.floor(rnd(s) * 2);
        for (let i = 0; i < count; i++) s.hostages.push({ x: gx + 60 + i * 14 + rand(s, -3, 3), state: 'waiting', dir: -1, anim: Math.floor(rnd(s) * 100), carrier: -1, blocked: 0, flee: false, vip: false, wounded: false, bleed: 0, bleeding: false });
    }
    function spawnAiHeli(s) {
        const a = s.ai, base = s.bases[1];
        a.boss = s.wave % BOSS_EVERY === 0;
        a.x = base.x - 80; a.y = 110; a.vx = -a.speed; a.dir = -1; a.shootCooldown = 90; a.burst = 0; a.mode = 0; a.modeTimer = 0; a.repaired = false; a.lastEvade = -999;
        const baseHp = 150 + (s.wave - 1) * 40, t = threat(s);
        a.maxHealth = Math.round(a.boss ? baseHp * 2.2 * Math.sqrt(t) : baseHp * t); a.health = a.maxHealth;
        a.speed = Math.min(4.2, 2 + (s.wave - 1) * 0.25 + (a.boss ? 0.4 : 0)); a.alive = true; a.respawn = 0;
        a.width = a.boss ? 78 : 60; a.height = a.boss ? 30 : 24;
        if (a.boss) { text(s, a.x, a.y - 30, 'GUNSHIP INBOUND', '#f66', true); snd(s, 'die'); }
    }
    function setupWave(s, n) {
        // Player soldiers garrisoned in huts or still under parachutes carry over as ground troops
        const keep = [];
        s.huts.forEach(h => { const g = h.garrison; if (g && g.team !== AI) for (let i = 0; i < g.count; i++) keep.push(makeSoldier(s, g.team, Math.max(150, hutDoor(h) - 30 - i * 12), marchDir(s, g.team))); });
        s.paras.forEach(k => { if (k.team !== AI) keep.push(makeSoldier(s, k.team, k.x - UNITS.soldier.width / 2, k.dir)); });
        s.convoyTimer = CONVOY.every; s.supplyTimer = SUPPLY.every;
        s.wave = n; s.waveRescued = 0; s.waveLost = 0; s.waveBonus = 0;
        s.hostages = []; s.huts = []; s.bullets = []; s.shells = []; s.bombs = []; s.pickups = []; s.strikes = []; s.paras = [];
        s.units = s.units.filter(u => u.team !== AI).concat(keep);
        s.tankSpawnTimer = 0;
        s.balloons = [];
        // War chest: a lump sum per wave plus a quarter of what was left unspent (no unbounded hoarding)
        s.aiCredits = Math.round(s.aiCredits * 0.25) + Math.round((150 + n * 120) * threat(s));
        const eb = s.bases[1];
        eb.maxHealth = Math.round((400 + (n - 1) * 150) * threat(s)); eb.health = eb.maxHealth; eb.destroyed = false;
        s.players.forEach(p => {
            // Co-op: a pilot who was out of lives comes back if the squad has a life to spend
            if (s.mode === 'coop' && !p.alive && !p.canRespawn && s.lives > 0) { s.lives--; p.canRespawn = true; resetPlayer(s, p); p.invuln = 90; text(s, cx(p), p.y - 30, 'REDEPLOYED', '#8f8'); }
            else if (p.alive) resetPlayer(s, p);
        });
        const groups = s.mode !== 'versus' && n >= COMMAND_WAVE ? 3 : Math.min(2 + n, 7);
        const span = (WORLD_WIDTH - 900) / groups;
        for (let g = 0; g < groups; g++) spawnHostageGroup(s, 480 + g * span + rand(s, 40, span - 120));
        const tankCount = 2 + n + (s.mode === 'coop' ? 1 : 0);
        for (let i = 0; i < tankCount; i++) {
            let tx = rand(s, 380, WORLD_WIDTH - 260), tries = 0;
            while (tries++ < 20 && s.huts.some(h => Math.abs(h.x + 40 - tx) < 160)) tx = rand(s, 380, WORLD_WIDTH - 260);
            s.units.push(makeTank(s, AI, tx, pick(s, [-1, 1]) * (0.8 + n * 0.15)));
        }
        // Anti-air emplacements guard the approach to the enemy base from wave 3
        // From wave 2: one VIP per wave, and a few wounded who only last 60 s once you land nearby
        if (n >= 2) {
            s.hostages[Math.floor(rnd(s) * s.hostages.length)].vip = true;
            for (let i = Math.min(3, Math.floor(n / 2)); i > 0; i--) { const h = pick(s, s.hostages); if (!h.vip) { h.wounded = true; h.bleed = WOUND_FRAMES; } }
        }
        const aaCount = n >= 3 ? Math.min(n >= 7 ? 6 : 3, 1 + Math.floor((n - 3) / 2)) : 0;
        for (let i = 0; i < aaCount; i++) {
            let ax = rand(s, WORLD_WIDTH * 0.55, WORLD_WIDTH - 300), tries = 0;
            while (tries++ < 20 && (s.huts.some(h => Math.abs(h.x + 40 - ax) < 140) || s.units.some(u => u.type === 'aa' && Math.abs(u.x - ax) < 160))) ax = rand(s, WORLD_WIDTH * 0.55, WORLD_WIDTH - 300);
            const gun = makeAA(s, ax);
            if (n >= 5 && (i % 2 === 0 || n >= 8)) gun.sam = true; // from wave 5, homing missile launchers
            s.units.push(gun);
        }
        const news = { 3: 'ANTI-AIR GUNS AHEAD', 4: 'HEAVY ARMOUR SIGHTED', 5: 'HOMING MISSILES: BOOST OR USE FLARES' }[n]
            || (s.mode !== 'versus' && n >= COMMAND_WAVE ? 'COMMAND PHASE: DESTROY THE ENEMY BASE' : null);
        if (news) s.players.forEach(p => text(s, p.x + 30, p.y - 60, news, '#f66', true));
        spawnAiHeli(s);
        s.players.forEach(p => text(s, p.x + 30, p.y - 30, 'WAVE ' + n, '#ff0', true));
        snd(s, 'wave');
    }
    function setupVersus(s) {
        s.players.forEach(p => resetPlayer(s, p));
        for (let g = 0; g < 5; g++) spawnHostageGroup(s, WORLD_WIDTH * 0.28 + g * (WORLD_WIDTH * 0.42 / 5) + rand(s, 0, 120));
        s.hostageTimer = 0;
        text(s, WORLD_WIDTH / 2, 150, 'DESTROY THE ENEMY BASE', '#ff0', true);
        snd(s, 'wave');
    }

    // ---------------------------------------------------------------------
    // Queries
    // ---------------------------------------------------------------------
    function choppers(s) {
        const list = s.players.filter(p => p.alive);
        if (s.mode !== 'versus' && s.ai.alive) list.push(s.ai);
        return list;
    }
    // Teams are hostile unless they are both human teams in co-op
    function hostile(s, a, b) { return a !== b && !(s.mode === 'coop' && a !== AI && b !== AI); }
    function enemyBase(s, team) { return s.bases.find(b => hostile(s, b.team, team) && !b.destroyed) || null; }
    function ownBase(s, team) { return s.bases.find(b => !hostile(s, b.team, team)); }
    function marchDir(s, team) { return team === AI ? -1 : (s.mode === 'versus' && team === 1 ? -1 : 1); }
    function nearestPlayer(s, x) {
        let best = null, bd = Infinity;
        s.players.forEach(p => { if (!p.alive) return; const d = Math.abs(p.x - x); if (d < bd) { bd = d; best = p; } });
        return best;
    }
    const hutDoor = h => h.x + h.w / 2;
    function hutOf(s, x) {
        let best = null, bestD = 110;
        s.huts.forEach(h => { const d = Math.abs(x - (h.x + 80)); if (d < bestD) { bestD = d; best = h; } });
        return best;
    }
    const hutBlocks = (s, h, team) => !!(h && h.garrison && hostile(s, h.garrison.team, team));

    // ---------------------------------------------------------------------
    // Economy
    // ---------------------------------------------------------------------
    function earn(s, p, amount, x, y) {
        p.credits += amount;
        if (x !== undefined) text(s, x, y, '+$' + amount, '#8f8');
    }
    function comboPoints(p, pts) {
        p.comboTimer = 150; p.combo++;
        if (p.stats && p.combo > p.stats.maxCombo) p.stats.maxCombo = p.combo;
        return Math.round(pts * Math.min(3, 1 + (p.combo - 1) * 0.25));
    }
    function comboLabel(p) { return p.combo > 1 ? '  x' + String(Math.min(3, 1 + (p.combo - 1) * 0.25)).replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '') : ''; }
    // Kills scored while parked, or from right beside your own base, pay nothing in solo/co-op:
    // otherwise sitting on the repair pad holding fire is a risk-free infinite score loop.
    function camping(s, p) {
        if (s.mode === 'versus' || !p) return false;
        const b = ownBase(s, p.team);
        return p.landed || (b && Math.abs(cx(p) - cx(b)) < BASE_SAFE);
    }
    function award(s, p, pts, x, y, cash, big) {
        if (camping(s, p)) { text(s, x, y, 'NO BOUNTY NEAR BASE', '#aaa'); return; }
        const final = comboPoints(p, pts);
        p.score += final;
        if (cash) p.credits += cash;
        text(s, x, y, '+' + final + (cash ? ' +$' + cash : '') + comboLabel(p), p.combo > 1 ? '#ff0' : '#fff', big);
    }
    function fielded(s, team) {
        return s.units.filter(u => u.team === team).length + s.paras.filter(k => k.team === team).length
            + s.players.filter(q => q.team === team).reduce((a, q) => a + q.troops, 0);
    }
    const trained = p => 1 + ((p && p.upgrades.training) || 0) * UPGRADES.training.bonus;
    function makeTech(s, p, type, x, dir) {
        const def = UNITS[type], k = trained(p) * veteran(s), hp = Math.round(def.health * k);
        const y = type === 'drone' ? GROUND_Y - def.alt : GROUND_Y - def.height;
        return { team: p.team, type, x, y, baseY: y, width: def.width, height: def.height, vx: 0, dir, vet: k, speed: def.speed * rand(s, 0.9, 1.1),
            health: hp, maxHealth: hp, range: def.range, fireTimer: rand(s, 10, def.fireRate), angle: 0, anim: 0, moving: true, ai: false,
            shots: 0, armed: type === 'drone' && p.upgrades.drones >= 2 };
    }
    // Heavy armour: each level adds 30% of the tank's base health and extra gun range
    function armourTank(u, levels) {
        const add = Math.round(UNITS.tank.health * (u.vet || 1) * UPGRADES.heavy.bonus * levels);
        u.maxHealth += add; u.health += add; u.range += UPGRADES.heavy.range * levels; u.heavy = (u.heavy || 0) + levels;
    }
    // Field medics: the player's troops slowly heal anywhere on the battlefield
    function medicTick(s) {
        s.players.forEach(p => {
            const lvl = p.upgrades.medics || 0;
            if (!lvl || s.frame % UPGRADES.medics.every[lvl]) return;
            s.units.forEach(u => { if (u.team === p.team && !u.ai && u.type !== 'truck' && !u.fixed && u.health < u.maxHealth) u.health = Math.min(u.maxHealth, u.health + 1); });
        });
    }
    // Logistics: troops cost less
    function unitCost(p, type) { const lvl = (p && p.upgrades.logistics) || 0; return Math.round(UNITS[type].cost * (1 - UPGRADES.logistics.discount[lvl])); }
    // Reserves: a free (trained) soldier marches out of base on a timer while there's room under the troop cap
    function reservesTick(s) {
        if (s.status !== 'playing') return;
        s.players.forEach(p => {
            const lvl = p.upgrades.reserves || 0;
            if (!lvl || s.frame % UPGRADES.reserves.every[lvl] || fielded(s, p.team) >= allyCap(s)) return;
            const b = ownBase(s, p.team); if (!b || b.destroyed) return;
            const dir = marchDir(s, p.team), x = dir === 1 ? b.x + b.width + 42 : b.x - 50;
            const u = makeSoldier(s, p.team, x, dir), k = trained(p);
            u.health = u.maxHealth = Math.round(u.maxHealth * k); u.vet = (u.vet || 1) * k;
            s.units.push(u);
            text(s, x, GROUND_Y - 40, 'RESERVES ARRIVE', '#8f8');
        });
    }
    function buyUnit(s, p, type) {
        const def = has(UNITS, type) ? UNITS[type] : null;
        if (!def || !p.alive) return false;
        if (def.tech && !p.upgrades[def.tech]) {
            text(s, cx(p), p.y - 30, 'RESEARCH ' + UPGRADES[def.tech].name + ' FIRST', '#f66'); snd(s, 'denied', cx(p), p.team); return false;
        }
        const mine = fielded(s, p.team);
        const cost = unitCost(p, type);
        if (p.credits < cost || mine >= allyCap(s)) {
            text(s, cx(p), p.y - 30, p.credits < cost ? 'NEED $' + cost : 'TROOP LIMIT', '#f66');
            snd(s, 'denied', cx(p), p.team);
            return false;
        }
        p.credits -= cost; p.stats.unitsBought++;
        const b = ownBase(s, p.team), dir = marchDir(s, p.team);
        const x = dir === 1 ? b.x + b.width + 42 + rand(s, -8, 8) : b.x - 42 - def.width + rand(s, -8, 8);
        let unit;
        if (type === 'tank') unit = Object.assign(makeTank(s, p.team, x, 0), { dir, angle: dir === 1 ? 0 : Math.PI });
        else if (def.tech) unit = makeTech(s, p, type, x, dir);
        else unit = makeSoldier(s, p.team, x, dir);
        if (type === 'soldier' || type === 'tank') { const k = trained(p); unit.health = unit.maxHealth = Math.round(unit.maxHealth * k); unit.vet = (unit.vet || 1) * k; }
        if (type === 'tank' && p.upgrades.heavy) armourTank(unit, p.upgrades.heavy);
        s.units.push(unit);
        parts(s, x, GROUND_Y - 4, 6, { speed: 1, colors: ['#9c9', '#cfc'], size: 3, life: 25, up: 0.6 });
        text(s, cx(p), p.y - 30, def.name + ' DEPLOYED  -$' + cost, '#8f8');
        snd(s, 'deploy', cx(p), p.team);
        return true;
    }
    function callAirstrike(s, p) {
        if (!p.alive) return false;
        const x = cx(p), y = p.y - 30;
        if (p.strikeCooldown > 0) { text(s, x, y, 'AIRSTRIKE IN ' + Math.ceil(p.strikeCooldown / 60) + 'S', '#f66'); snd(s, 'denied', cx(p), p.team); return false; }
        if (p.credits < AIRSTRIKE.cost) { text(s, x, y, 'NEED $' + AIRSTRIKE.cost, '#f66'); snd(s, 'denied', cx(p), p.team); return false; }
        p.credits -= AIRSTRIKE.cost; p.strikeCooldown = AIRSTRIKE.cooldown; p.stats.strikes++;
        const dir = p.dir;
        s.strikes.push({ team: p.team, dir, x: clamp(dir === 1 ? x - 520 : x + 520, -180, WORLD_WIDTH + 180), y: 34, targetX: x, bombsLeft: AIRSTRIKE.bombs, dropTimer: 0, armed: false });
        text(s, x, y, 'AIRSTRIKE INBOUND  -$' + AIRSTRIKE.cost, '#fc6', true);
        snd(s, 'wave', cx(p), p.team);
        return true;
    }
    // One key does both: landed next to your soldiers it loads them, airborne it drops one by parachute
    function loadOrDrop(s, p) {
        if (!p.alive) return false;
        const x = cx(p), y = p.y - 30;
        if (p.landed) {
            let loaded = 0;
            const pad = ownBase(s, p.team), onPad = pad && overlap(p, pad), reach = onPad ? LOAD_RANGE + pad.width / 2 + 20 : LOAD_RANGE;
            const from = onPad ? cx(pad) : x;
            for (let i = s.units.length - 1; i >= 0 && p.troops < MAX_TROOPS; i--) {
                const u = s.units[i];
                if (u.team === p.team && u.type === 'soldier' && Math.abs(cx(u) - from) < reach) { s.units.splice(i, 1); p.troops++; loaded++; }
            }
            if (loaded > 0) { text(s, x, y, '+' + loaded + ' TROOPS ABOARD (' + p.troops + '/' + MAX_TROOPS + ')', '#9cf'); snd(s, 'pickup', cx(p), p.team); return true; }
            if (p.troops >= MAX_TROOPS) text(s, x, y, 'TROOP BAY FULL', '#f66');
            else text(s, x, y, 'NO SOLDIERS NEARBY TO LOAD', '#f66');
            snd(s, 'denied', cx(p), p.team);
            return false;
        }
        if (p.troops <= 0) { text(s, x, y, 'NO TROOPS ABOARD - LAND BY SOLDIERS TO LOAD', '#f66'); snd(s, 'denied', cx(p), p.team); return false; }
        p.troops--; p.stats.troopsDropped++;
        s.paras.push({ team: p.team, x, y: p.y + p.height + 6, vx: p.vx * 0.5, vy: 2.2, dir: marchDir(s, p.team), anim: 0 });
        text(s, x, y, 'PARATROOPER AWAY (' + p.troops + ' LEFT)', '#9cf');
        snd(s, 'deploy', cx(p), p.team);
        return true;
    }
    function updateParas(s) {
        for (let i = s.paras.length - 1; i >= 0; i--) {
            const k = s.paras[i];
            k.anim++;
            // Canopy opens after a short fall, then a slow drift down
            k.vy = k.anim < 12 ? k.vy : Math.max(1.0, k.vy * 0.9);
            k.vx *= 0.97;
            k.x += k.vx; k.y += k.vy;
            k.x = clamp(k.x, 20, WORLD_WIDTH - 20);
            if (k.y >= GROUND_Y - UNITS.soldier.height) {
                s.paras.splice(i, 1);
                const sol = makeSoldier(s, k.team, k.x - UNITS.soldier.width / 2, k.dir);
                s.units.push(sol);
                parts(s, k.x, GROUND_Y - 4, 5, { speed: 1, colors: ['#ddd', '#9c9'], size: 3, life: 20, up: 0.5 });
            }
        }
    }
    function toggleRally(s, p) {
        if (!p.alive) return false;
        if (p.rally === null) { p.rally = clamp(cx(p), 80, WORLD_WIDTH - 80); text(s, cx(p), p.y - 30, 'TROOPS: HOLD THIS LINE', '#9cf'); }
        else { p.rally = null; text(s, cx(p), p.y - 30, 'TROOPS: ADVANCE!', '#9cf'); }
        snd(s, 'pickup', cx(p), p.team);
        return true;
    }
    function updateStrikes(s) {
        for (let i = s.strikes.length - 1; i >= 0; i--) {
            const k = s.strikes[i];
            k.x += k.dir * AIRSTRIKE.speed;
            if (!k.armed && Math.abs(k.x - k.targetX) < 110) k.armed = true;
            if (k.bombsLeft > 0 && k.armed) {
                if (--k.dropTimer <= 0) {
                    k.dropTimer = 10; k.bombsLeft--;
                    s.bombs.push({ team: k.team, x: k.x, y: k.y + 10, vx: k.dir * 2.5, vy: 1.5 });
                    snd(s, 'bomb', k.x);
                }
            }
            // Leave only once off the map AND done (all bombs dropped, or well past the target)
            if ((k.x < -200 || k.x > WORLD_WIDTH + 200) && (k.bombsLeft === 0 || (k.x - k.targetX) * k.dir > 400)) s.strikes.splice(i, 1);
        }
    }
    function upgradeCost(p, type) {
        if (!has(UPGRADES, type)) return null;
        const def = UPGRADES[type];
        return p.upgrades[type] >= def.costs.length ? null : def.costs[p.upgrades[type]];
    }
    function buyUpgrade(s, p, type) {
        const def = has(UPGRADES, type) ? UPGRADES[type] : null;
        if (!def || !p.alive) return false;
        const cost = upgradeCost(p, type), x = cx(p), y = p.y - 30;
        if (cost === null) { text(s, x, y, def.name + ' MAXED', '#f66'); snd(s, 'denied', cx(p), p.team); return false; }
        if (def.requires && !p.upgrades[def.requires]) { text(s, x, y, 'NEEDS ' + UPGRADES[def.requires].name, '#f66'); snd(s, 'denied', cx(p), p.team); return false; }
        if (p.credits < cost) { text(s, x, y, 'NEED $' + cost, '#f66'); snd(s, 'denied', cx(p), p.team); return false; }
        p.credits -= cost;
        p.upgrades[type]++;
        if (type === 'armor') { p.maxHealth += def.bonus; p.health += def.bonus; }
        if (type === 'engine') p.speed += def.bonus;
        if (type === 'flares') p.flares = p.upgrades.flares * def.bonus;
        if (type === 'missiles') p.aam += def.bonus;
        if (type === 'bay') { p.maxBombs += def.bonus; p.bombs += def.bonus; }
        if (type === 'heavy') s.units.forEach(u => { if (u.team === p.team && u.type === 'tank' && !u.ai) armourTank(u, 1); });
        if (type === 'drones' && p.upgrades.drones >= 2) s.units.forEach(u => { if (u.team === p.team && u.type === 'drone') u.armed = true; });
        parts(s, x, cy(p), 14, { speed: 2.5, colors: ['#8f8', '#fff', '#ff0'], size: 3, life: 30 });
        text(s, x, y, def.name + ' LEVEL ' + p.upgrades[type] + '  -$' + cost, '#8f8', true);
        if (def.perks && def.perks[p.upgrades[type]]) text(s, x, y - 22, 'NEW: ' + def.perks[p.upgrades[type]], '#ffd23f', true);
        snd(s, 'dropoff', cx(p), p.team);
        return true;
    }

    // ---------------------------------------------------------------------
    // Players
    // ---------------------------------------------------------------------
    function shoot(s, p) {
        if (p.fireCooldown > 0) return;
        const bx = p.dir === 1 ? p.x + p.width : p.x - 8;
        s.bullets.push({ team: p.team, owner: p.id, x: bx, y: p.y + p.height / 2 - 1, vx: p.dir * 9 + p.vx * 0.5, width: 8, height: 3, life: 60, pierce: perk(p, 'gun', 4) ? 1 : 0 });
        p.fireCooldown = UPGRADES.gun.cooldown[p.upgrades.gun];
        snd(s, 'shoot', bx, p.team);
    }
    function nearestAir(s, team, x, y) {
        let best = null, bd = Infinity;
        choppers(s).forEach(c => { if (!hostile(s, c.team, team)) return; const m = dist(cx(c) - x, cy(c) - y); if (m < bd) { bd = m; best = c; } });
        return best ? { c: best, d: bd } : null;
    }
    const aamMax = p => AAM.max + (p.upgrades.missiles || 0) * UPGRADES.missiles.bonus;
    function nearestGround(s, team, x, y) {
        let best = null, bd = Infinity;
        s.units.forEach(u => { if (!hostile(s, u.team, team)) return; const m = dist(cx(u) - x, cy(u) - y); if (m < bd) { bd = m; best = u; } });
        return best ? { c: best, d: bd } : null;
    }
    // Warheads: the player's missiles hit harder and carry a splash charge
    function arm(b, p) { const lvl = p.upgrades.warhead || 0; if (!lvl) return; b.dmg = Math.round(b.dmg * UPGRADES.warhead.dmg[lvl]); b.splash = UPGRADES.warhead.splash[lvl]; if (lvl >= 2) b.seek = 0.22; if (lvl >= 3) b.cluster = 3; }
    function splashBlast(s, b, owner) {
        explosion(s, b.x, Math.min(b.y, GROUND_Y), false);
        for (let j = s.units.length - 1; j >= 0; j--) {
            const u = s.units[j];
            if (hostile(s, u.team, b.team) && dist(cx(u) - b.x, cy(u) - b.y) < b.splash) damageUnit(s, j, Math.round(b.dmg * 0.5), owner ? { player: owner, direct: false } : null, 'BLAST');
        }
        // Cluster warheads scatter bomblets that fall on whatever is below
        for (let k = 0; k < (b.cluster || 0); k++) s.bombs.push({ team: b.team, x: b.x, y: Math.min(b.y, GROUND_Y - 30), vx: (k - (b.cluster - 1) / 2) * 1.6, vy: -2.5 });
    }
    const perk = (p, type, lvl) => (p.upgrades[type] || 0) >= lvl;
    function fireAam(s, p) {
        if (p.aamCooldown > 0) return;
        const x = cx(p), y = p.y - 30;
        if (p.aam <= 0) { text(s, x, y, 'NO MISSILES - REARM AT BASE', '#f66'); snd(s, 'denied', x, p.team); return; }
        const t = nearestAir(s, p.team, x, cy(p));
        // No aircraft in range: the missile goes for the nearest enemy ground unit instead
        const g = !t || t.d > AAM.range ? nearestGround(s, p.team, x, cy(p)) : null;
        if ((!t || t.d > AAM.range) && (!g || g.d > AAM.range)) { text(s, x, y, 'NO TARGET', '#f66'); snd(s, 'denied', x, p.team); return; }
        p.aam--; p.aamCooldown = AAM.cooldown;
        s.shells.push({ team: p.team, owner: p.id, x: x + p.dir * 20, y: p.y + p.height + 3, vx: p.dir * 3 + p.vx, vy: 0.5, width: 9, height: 9, dmg: AAM.dmg, life: AAM.life, kind: g ? 'agm' : 'aam' });
        arm(s.shells[s.shells.length - 1], p);
        snd(s, 'bomb', x, p.team);
    }
    // Barrage: every missile in the rack leaves at once in a fan, spread across the nearest targets
    function liveTarget(s, c) { return c && (s.units.includes(c) || (choppers(s).includes(c) && c.alive !== false)); }
    function fireBarrage(s, p) {
        const x = cx(p), y = p.y - 30;
        if (p.barrageCooldown > 0) { text(s, x, y, 'BARRAGE RELOADING ' + Math.ceil(p.barrageCooldown / 60) + 's', '#f96'); snd(s, 'denied', x, p.team); return; }
        if (p.aam < BARRAGE.min) { text(s, x, y, 'BARRAGE NEEDS ' + BARRAGE.min + ' MISSILES', '#f66'); snd(s, 'denied', x, p.team); return; }
        const targets = [];
        choppers(s).forEach(c => { if (hostile(s, c.team, p.team) && c.alive !== false) { const d = dist(cx(c) - x, cy(c) - cy(p)); if (d <= BARRAGE.range) targets.push({ c, d, air: 1 }); } });
        s.units.forEach(u => { if (hostile(s, u.team, p.team)) { const d = dist(cx(u) - x, cy(u) - cy(p)); if (d <= BARRAGE.range) targets.push({ c: u, d, air: 0 }); } });
        if (!targets.length) { text(s, x, y, 'NO TARGETS', '#f66'); snd(s, 'denied', x, p.team); return; }
        targets.sort((a, b) => b.air - a.air || a.d - b.d);
        const n = p.aam;
        for (let i = 0; i < n; i++) {
            const t = targets[i % targets.length], f = n > 1 ? i / (n - 1) : 0.5;
            s.shells.push({ team: p.team, owner: p.id, x: x + p.dir * (14 + (i % 2) * 8), y: p.y + p.height + 3, vx: p.dir * (2 + f * 2) + p.vx, vy: -2.6 + f * 3.4,
                width: 9, height: 9, dmg: AAM.dmg, life: AAM.life + 30, kind: t.air ? 'aam' : 'agm', lock: t.c });
            arm(s.shells[s.shells.length - 1], p);
        }
        p.aam = 0; p.aamCooldown = AAM.cooldown; p.barrageCooldown = BARRAGE.cooldown;
        text(s, x, y, 'BARRAGE x' + n + '!', '#fd4');
        snd(s, 'bomb', x, p.team); snd(s, 'bomb', x, p.team);
    }
    function dropBomb(s, p) {
        if (p.bombs <= 0 || p.landed) return;
        s.bombs.push({ team: p.team, x: cx(p), y: p.y + p.height + 4, vx: p.vx * 0.8, vy: 1 });
        p.bombs--;
        snd(s, 'bomb', cx(p), p.team);
    }
    function damagePlayer(s, p, amount, why) {
        if (!p.alive || p.invuln > 0 || s.status !== 'playing') return;
        if (p.stats) p.stats.dmgTaken += Math.min(p.health, Math.round(amount));
        p.health = Math.max(0, p.health - amount);
        p.invuln = perk(p, 'armor', 4) ? 75 : 40;
        fx(s, { t: 'shake', v: 5, team: p.team });
        snd(s, 'hit', cx(p), p.team);
        parts(s, cx(p), cy(p), 6, { speed: 2, colors: ['#ff0', '#f80'], size: 3, life: 20 });
        if (why) text(s, cx(p), p.y - 20, why, '#f66');
        if (p.health <= 0) killPlayer(s, p);
    }
    function killPlayer(s, p) {
        p.alive = false; p.deaths++; p.spin = 0; p.respawn = 0;
        explosion(s, cx(p), cy(p), false);
        snd(s, 'die', cx(p), p.team);
        // Anyone aboard is lost
        s.hostages.forEach(h => { if (h.state === 'aboard' && h.carrier === p.id) { h.state = 'dead'; p.lost++; s.waveLost++; } });
        p.carrying = 0;
        if (p.troops > 0) { text(s, cx(p), p.y - 70, p.troops + ' TROOPS LOST', '#f88'); p.troops = 0; }
        if (s.mode === 'solo') {
            if (s.lives > 0) { s.lives--; p.canRespawn = true; text(s, cx(p), p.y - 56, s.lives === 0 ? 'LAST CHOPPER' : s.lives + (s.lives === 1 ? ' SPARE CHOPPER' : ' SPARE CHOPPERS'), '#fc6'); return; }
            p.canRespawn = false; s.status = 'dying'; s.statusTimer = 0; return;
        }
        if (s.status === 'playing') text(s, cx(p), p.y - 40, p.name + ' DOWN', '#f66', true);
        if (s.mode === 'coop') {
            if (s.lives > 0) { s.lives--; p.canRespawn = true; text(s, cx(p), p.y - 56, s.lives + (s.lives === 1 ? ' LIFE LEFT' : ' LIVES LEFT'), '#fc6'); }
            else {
                p.canRespawn = false;
                if (!s.players.some(o => o.alive || o.canRespawn)) endMatch(s, null, 'SQUAD WIPED ON WAVE ' + s.wave);
            }
        } else p.canRespawn = true;
    }
    function updateDyingPlayer(s, p) {
        p.vy += GRAVITY; p.vx *= 0.98; p.x += p.vx; p.y += p.vy; p.spin += 0.15; p.respawn++;
        if (p.respawn % 3 === 0) parts(s, cx(p), p.y, 1, { speed: 0.5, colors: ['#333', '#f60'], size: 6, life: 30, up: 0.5 });
        if (p.y + p.height >= GROUND_Y || p.respawn > 120) {
            p.y = GROUND_Y - p.height; p.vy = 0; p.vx = 0;
            if (p.respawn <= 120) { explosion(s, cx(p), cy(p), true); p.respawn = 121; }
        }
        if (p.canRespawn && p.respawn >= 121 + 180) {
            resetPlayer(s, p);
            p.invuln = 90; p.canRespawn = false;
            text(s, cx(p), p.y - 30, 'REDEPLOYED', '#8f8');
        }
    }
    function unloadHostages(s, p) {
        const n = p.carrying;
        s.hostages.forEach(h => {
            if (h.state !== 'aboard' || h.carrier !== p.id) return;
            h.state = 'saved';
            if (h.vip) { p.score += 1000; earn(s, p, 150); text(s, cx(p), p.y - 64, 'VIP RESCUED +1000 +$150', '#ffd700', true); }
            if (h.wounded && h.bleed > WOUND_FRAMES / 2) { p.score += 150; text(s, cx(p), p.y - 80, 'SAVED IN TIME +150', '#8f8'); }
        });
        p.rescued += n; s.waveRescued += n;
        let pts = n * 100; if (n === MAX_CARRY) { pts += 200; p.stats.fullLoads++; }
        p.score += pts; p.carrying = 0;
        text(s, cx(p), p.y - 24, '+' + pts + (n === MAX_CARRY ? ' FULL LOAD' : ''), '#ff0', true);
        earn(s, p, n * Math.round(40 * threat(s)), cx(p), p.y - 44);
        snd(s, 'dropoff', cx(p), p.team);
    }
    function updatePlayer(s, p, inp) {
        if (!p.alive) { if (s.mode !== 'solo' || p.canRespawn) updateDyingPlayer(s, p); return; }
        // Jet booster: hold to sprint across the map while the meter lasts; it recharges after a pause
        const wantBoost = !!inp.bo && (inp.l || inp.r) && p.boost > 0 && !p.landed;
        if (wantBoost) { p.boost = Math.max(0, p.boost - BOOST.drain); p.boostIdle = 0; }
        else if (++p.boostIdle > BOOST.regenDelay && p.boost < BOOST.max) p.boost = Math.min(BOOST.max, p.boost + BOOST.regen);
        if (wantBoost && !p.boosting) snd(s, 'wave', cx(p), p.team);
        p.boosting = wantBoost;
        const sp = p.speed * (wantBoost ? BOOST.speedMul : 1);
        const targetVx = inp.l ? -sp : inp.r ? sp : 0;
        if (inp.l) p.dir = -1; else if (inp.r) p.dir = 1;
        p.vx += (targetVx - p.vx) * (wantBoost ? 0.2 : 0.12);
        if (inp.u) p.vy -= 0.5;
        p.vy += GRAVITY;
        if (inp.d) p.vy += 0.3;
        p.vy = clamp(p.vy, -4.5, 5);
        p.x += p.vx; p.y += p.vy;
        p.x = clamp(p.x, 0, WORLD_WIDTH - p.width);
        if (p.y < 26) { p.y = 26; p.vy = Math.max(0, p.vy); }
        if (p.y + p.height >= GROUND_Y) {
            if (p.vy >= 4.9 && !p.landed) damagePlayer(s, p, 10, 'HARD LANDING');
            p.y = GROUND_Y - p.height; p.vy = 0; p.vx *= 0.8; p.landed = true;
        } else p.landed = false;
        p.tilt += ((p.vx / p.speed) * (p.boosting ? 0.14 : 0.2) - p.tilt) * 0.1;
        if (p.upgrades.repair && p.health < p.maxHealth && s.frame % UPGRADES.repair.every[p.upgrades.repair] === 0) p.health++;
        if (p.aamCooldown > 0) p.aamCooldown--;
        if (p.barrageCooldown > 0) p.barrageCooldown--;
        if (p.invuln > 0) p.invuln--;
        if (p.fireCooldown > 0) p.fireCooldown--;
        if (p.comboTimer > 0 && --p.comboTimer === 0) p.combo = 0;
        if (inp.f) shoot(s, p);
        if (inp.b) dropBomb(s, p);
        if (p.strikeCooldown > 0) p.strikeCooldown--;
        if (!Number.isFinite(p.credits)) p.credits = 0;
        if (inp.buy && BUY_CODES.includes(inp.buy)) {
            if (has(UNITS, inp.buy)) buyUnit(s, p, inp.buy);
            else if (has(UPGRADES, inp.buy)) buyUpgrade(s, p, inp.buy);
            else if (inp.buy === 'strike') callAirstrike(s, p);
            else if (inp.buy === 'rally') toggleRally(s, p);
            else if (inp.buy === 'troops') loadOrDrop(s, p);
            else if (inp.buy === 'aam') fireAam(s, p);
            else if (inp.buy === 'barrage') fireBarrage(s, p);
            else if (FORT_CODES.includes(inp.buy)) fortify(s, p, +inp.buy.slice(4));
        }
        if (p.health < p.maxHealth * 0.4 && s.frame % 5 === 0) parts(s, cx(p) + rand(s, -6, 6), p.y + 6, 1, { speed: 0.3, colors: ['#444'], size: 5, life: 40, up: 0.8 });
        // Forward landing zone: a bunker your troops hold takes hostages off your hands (no repair or rearm)
        if (p.landed && p.carrying > 0) {
            const lz = s.huts.find(h => !h.ruined && h.level >= 1 && h.garrison && !hostile(s, h.garrison.team, p.team) && Math.abs(cx(p) - hutDoor(h)) < 70);
            if (lz) { unloadHostages(s, p); text(s, cx(p), p.y - 100, 'FORWARD LZ', '#9cf'); }
        }
        // Landed at a bunker your side holds: the crew patches it up and scrounges bombs
        if (p.landed && !overlap(p, ownBase(s, p.team))) {
            const fb = s.huts.find(h => !h.ruined && h.level >= 1 && h.garrison && !hostile(s, h.garrison.team, p.team) && Math.abs(cx(p) - hutDoor(h)) < 70);
            if (fb) {
                if (fb.hp < HUT_HP[fb.level] && s.frame % 3 === 0) { fb.hp++; if (s.frame % 60 === 0) text(s, hutDoor(fb), GROUND_Y - fb.h - 60, 'REPAIRING', '#9cf'); }
                if (p.bombs < p.maxBombs && s.frame % 90 === 0) p.bombs++;
            }
        }
        // At own base: unload, repair, rearm
        const b = ownBase(s, p.team);
        if (p.landed && overlap(p, b)) {
            if (p.carrying > 0) unloadHostages(s, p);
            if (p.health < p.maxHealth && s.frame % 6 === 0) { p.health++; if (s.frame % 30 === 0) snd(s, 'heal', cx(p), p.team); }
            if (p.bombs < p.maxBombs && s.frame % 20 === 0) p.bombs++;
            if (p.aam < aamMax(p) && s.frame % 60 === 0) p.aam++;
        } else if (perk(p, 'missiles', 5) && p.aam < aamMax(p) && s.frame % 600 === 0) { p.aam++; text(s, cx(p), p.y - 24, '+1 MISSILE', '#9cf');
            if (p.flares < p.upgrades.flares * UPGRADES.flares.bonus && s.frame % 60 === 0) p.flares++;
        }
    }

    // ---------------------------------------------------------------------
    // Hostages
    // ---------------------------------------------------------------------
    // Winch: a slow, low hover counts as landed for picking up hostages
    function winching(p) {
        const lvl = p.upgrades.winch || 0;
        return lvl > 0 && p.alive && !p.landed && GROUND_Y - (p.y + p.height) < UPGRADES.winch.reach[lvl] && Math.abs(p.vx) < 1.6 && Math.abs(p.vy) < 1.6;
    }
    function updateHostages(s) {
        s.players.forEach(p => { p.winching = winching(p) && p.carrying < MAX_CARRY; });
        const landed = s.players.filter(p => p.alive && (p.landed || p.winching) && p.carrying < MAX_CARRY);
        s.hostages.forEach(h => {
            h.anim++;
            if (h.wounded && h.state !== 'saved' && h.state !== 'dead') {
                if (!h.bleeding && landed.some(p => Math.abs(cx(p) - h.x) < 280)) h.bleeding = true;
                if (h.bleeding && --h.bleed <= 0) {
                    if (h.state === 'aboard' && s.players[h.carrier]) s.players[h.carrier].carrying--;
                    killHostage(s, h, 'DIED OF WOUNDS');
                    return;
                }
            }
            if (h.state !== 'waiting' && h.state !== 'running') return;
            let best = null, bestD = 280;
            const hut = h.flee ? null : hutOf(s, h.x);
            // Held by the computer for too long: the hostages slip out and walk home on their own
            if (s.mode !== 'versus' && !h.flee) {
                if (hut && hut.garrison && hut.garrison.team === AI) {
                    if (++h.blocked >= HOSTAGE_ESCAPE) {
                        h.flee = true;
                        if (!hut.escaped) { hut.escaped = true; text(s, hutDoor(hut), GROUND_Y - hut.h - 40, 'HOSTAGES ESCAPE ON FOOT!', '#fd4', true); }
                    }
                } else h.blocked = 0;
            }
            landed.forEach(p => {
                const d = Math.abs(cx(p) - h.x);
                if (d >= bestD) return;
                if (hutBlocks(s, hut, p.team)) {
                    if (hut.warnTimer <= 0) { hut.warnTimer = 150; text(s, cx(p), p.y - 36, 'HUT HELD BY ENEMY SOLDIERS - SEND INFANTRY', '#f66'); }
                    return;
                }
                bestD = d; best = p;
            });
            if (best) {
                const dx = cx(best) - h.x;
                h.state = 'running'; h.dir = dx < 0 ? -1 : 1; h.x += h.dir * (h.wounded ? 0.6 : 1.3);
                if (Math.abs(dx) < 8) {
                    h.state = 'aboard'; h.carrier = best.id; best.carrying++;
                    text(s, cx(best), best.y - 16, best.carrying + '/' + MAX_CARRY, '#ff0');
                    snd(s, 'pickup', cx(best), best.team);
                }
            } else if (h.flee) {
                // Walking home: exposed in the open (tanks can crush them), saved on reaching the pad
                const home = s.bases[0], hx = cx(home);
                h.state = 'running'; h.dir = hx < h.x ? -1 : 1; h.x += h.dir * 0.9;
                if (Math.abs(h.x - hx) < 30) { h.state = 'saved'; s.waveRescued++; text(s, hx, GROUND_Y - 60, 'HOSTAGE MADE IT HOME', '#8f8'); }
            } else h.state = 'waiting';
        });
        s.huts.forEach(h => { if (h.warnTimer > 0) h.warnTimer--; });
        if (s.mode === 'versus') {
            // Keep the middle of the map supplied with hostages
            const live = s.hostages.filter(h => h.state === 'waiting' || h.state === 'running').length;
            if (live < 6 && ++s.hostageTimer > 420) {
                s.hostageTimer = 0;
                const keep = s.huts.filter(h => h.garrison || s.hostages.some(o => (o.state === 'waiting' || o.state === 'running') && Math.abs(o.x - (h.x + 80)) < 90));
                s.huts = keep.length > 6 ? keep.filter(h => h.garrison).concat(keep.filter(h => !h.garrison).slice(-2)) : keep;
                spawnHostageGroup(s, rand(s, WORLD_WIDTH * 0.26, WORLD_WIDTH * 0.7));
                text(s, s.huts[s.huts.length - 1].x + 30, GROUND_Y - 70, 'HOSTAGES SPOTTED', '#fd4');
            }
        }
    }
    function killHostage(s, h, why) {
        h.state = 'dead';
        s.waveLost++;
        if (s.mode === 'solo') s.players[0].lost++;
        parts(s, h.x, GROUND_Y - 10, 8, { speed: 2, colors: ['#fd4', '#fff'], size: 3, life: 30, gravity: 0.1 });
        text(s, h.x, GROUND_Y - 40, why || 'HOSTAGE LOST', '#f55');
    }

    // ---------------------------------------------------------------------
    // Ground units (AI tanks, player soldiers and tanks)
    // ---------------------------------------------------------------------
    function findTarget(s, u) {
        const ux = cx(u);
        let best = null, bestD = Infinity;
        const flier = u.type === 'drone';
        s.units.forEach(o => {
            if (!hostile(s, o.team, u.team)) return;
            if (o.type === 'drone' && u.type !== 'tank' && u.type !== 'aa' && u.type !== 'rpg') return;
            if (u.type === 'aa' && o.type !== 'drone') return;
            const d = flier ? dist(cx(o) - ux, cy(o) - cy(u)) : Math.abs(cx(o) - ux);
            // Rocket teams go for armour first
            const w = u.type === 'rpg' && (o.type === 'tank' || o.type === 'aa' || o.type === 'truck') ? d * 0.5 : d;
            if (d < u.range && w < bestD) { bestD = w; best = { kind: o.type === 'drone' ? 'heli' : 'unit', x: cx(o), y: cy(o), obj: o }; }
        });
        if (u.type === 'rpg' && !best) {
            choppers(s).forEach(c => { if (!hostile(s, c.team, u.team) || c.alive === false) return; const d = dist(cx(c) - ux, cy(c) - u.y); if (d < u.range && d < bestD) { bestD = d; best = { kind: 'heli', x: cx(c), y: cy(c), obj: c }; } });
        }
        if (best) return best;
        const eb = enemyBase(s, u.team);
        if (eb && !u.ai) {
            const d = marchDir(s, u.team) === 1 ? eb.x - ux : ux - (eb.x + eb.width);
            if (d < u.range) return { kind: 'base', x: cx(eb), y: cy(eb), obj: eb };
        }
        if (u.type === 'tank' || u.type === 'aa') {
            let bh = null, bd = u.ai && u.type === 'tank' ? 320 : u.range;
            choppers(s).forEach(c => {
                if (!hostile(s, c.team, u.team)) return;
                const dx = cx(c) - ux, dy = cy(c) - u.y;
                const d = u.ai ? Math.abs(dx) : dist(dx, dy);
                if (d < bd && dy < -10) { bd = d; bh = { kind: 'heli', x: cx(c), y: cy(c), obj: c }; }
            });
            if (bh) return bh;
            // Skimming the ground no longer makes a chopper immune: AI tanks rake low choppers in front
            // with a coaxial machine gun (but never one sitting on its own repair pad)
            if (u.ai && u.type === 'tank') {
                let low = null, ld = COAX.range;
                choppers(s).forEach(c => {
                    if (!hostile(s, c.team, u.team) || c.team === AI) return;
                    const dx = cx(c) - ux, dy = cy(c) - u.y, pad = ownBase(s, c.team);
                    if (dy < -10 || Math.abs(dx) >= ld || sign(dx) !== u.dir) return;
                    if (pad && cx(c) > pad.x - 60 && cx(c) < pad.x + pad.width + 60) return;
                    ld = Math.abs(dx); low = { kind: 'coax', x: cx(c), y: cy(c), obj: c };
                });
                return low;
            }
            return null;
        }
        return null;
    }
    // Reactive armor: rockets and drone fire do less damage to a plated chopper
    function techDamage(c, dmg) { const lvl = (c.upgrades && c.upgrades.plating) || 0; return lvl ? Math.round(dmg * (1 - UPGRADES.plating.cut[lvl])) : dmg; }
    // Drone jammer: a hostile chopper with a jammer nearby stops a drone firing and slowly shorts it out
    function jammedBy(s, u) { return s.players.find(p => p.alive && p.upgrades.jammer && hostile(s, p.team, u.team) && Math.abs(cx(p) - cx(u)) < UPGRADES.jammer.range[p.upgrades.jammer] && Math.abs(cy(p) - u.y) < 200) || null; }
    function fireAt(s, u, target) {
        const n0 = s.shells.length;
        fireShot(s, u, target);
        if (!u.ai) for (let k = n0; k < s.shells.length; k++) s.shells[k].src = u;
        if (u.type === 'rpg' || u.type === 'drone') for (let k = n0; k < s.shells.length; k++) s.shells[k].tech = true;
    }
    function fireShot(s, u, target) {
        const def = UNITS[u.type], ux = cx(u);
        if (u.type === 'rpg') {
            const oy = u.y + 5, dx = target.x - ux, dy = target.y - oy, m = dist(dx, dy) || 1, sp = 5;
            s.shells.push({ team: u.team, x: ux + dx / m * 8, y: oy + dy / m * 8, vx: dx / m * sp, vy: dy / m * sp, width: 8, height: 5, dmg: Math.round(def.dmg * (u.vet || 1)), life: 70, kind: 'rpg' });
            snd(s, 'bomb', ux);
            return;
        }
        if (u.type === 'drone') {
            u.shots++;
            if (u.armed && u.shots % 4 === 0 && target.kind !== 'base') {
                s.shells.push({ team: u.team, x: ux, y: u.y + u.height, vx: u.dir * 2, vy: 1, width: 9, height: 9, dmg: 60, life: 120, kind: target.kind === 'heli' ? 'aam' : 'agm', lock: target.obj });
                snd(s, 'bomb', ux);
                return;
            }
            const oy = u.y + u.height, dx = target.x - ux, dy = target.y - oy, m = dist(dx, dy) || 1;
            s.shells.push({ team: u.team, x: ux, y: oy, vx: dx / m * 7, vy: dy / m * 7, width: 4, height: 4, dmg: Math.round(def.dmg * (u.vet || 1)), life: 50, kind: 'rifle' });
            snd(s, 'rifle', ux);
            return;
        }
        if (u.type === 'soldier') {
            s.shells.push({ team: u.team, x: ux + u.dir * 6, y: u.y + 7, vx: u.dir * 6, vy: 0, width: 5, height: 2, dmg: Math.round(def.dmg * (u.vet || 1)), life: 40, kind: 'rifle' });
            snd(s, 'rifle', ux);
        } else if (u.sam && target.kind === 'heli') {
            s.shells.push({ team: u.team, x: ux, y: u.y - 6, vx: 0, vy: -3, width: 9, height: 9, dmg: Math.round(26 * threat(s)), life: 240, kind: 'missile' });
            snd(s, 'bomb', ux);
        } else if (target.kind === 'heli') {
            const oy = u.y, lead = u.ai && s.wave >= 3 && target.obj ? (target.obj.vx || 0) * Math.min(30, s.wave * 4) : 0, dx = target.x + lead - ux, dy = target.y - oy;
            let vx = 0, vy = -5, dmg = u.type === 'aa' ? Math.round(AA.dmg * threat(s)) : u.ai ? Math.round(12 * threat(s)) : 20;
            {
                const mag = dist(dx, dy) || 1, sp = u.type === 'aa' ? 5.5 : u.ai ? 3.5 + s.wave * 0.3 : 5;
                vx = dx / mag * sp; vy = dy / mag * sp;
            }
            s.shells.push({ team: u.team, x: ux + vx * 2.5, y: oy + vy * 2.5, vx, vy, width: 7, height: 7, dmg, life: 140, kind: 'aa' });
            snd(s, 'enemyShoot', ux);
        } else {
            const dir = target.x < ux ? -1 : 1;
            s.shells.push({ team: u.team, x: ux + dir * 16, y: u.y + 6, vx: dir * 4.5, vy: 0, width: 6, height: 6, dmg: u.ai ? Math.round(14 * threat(s) * (u.heavy ? 1.5 : 1)) : Math.round(def.dmg * (u.vet || 1)), life: 90, kind: 'shell' });
            snd(s, u.ai ? 'enemyShoot' : 'shell');
        }
    }
    function updateUnits(s) {
        for (let i = s.units.length - 1; i >= 0; i--) {
            const u = s.units[i];
            u.anim++;
            const ux = cx(u);
            if (u.type === 'soldier' && tryEnterHut(s, i)) continue;
            if (u.type === 'drone') u.y = u.baseY + Math.round(Math.sin(u.anim * 0.05) * 6);
            if (u.type === 'truck') {
                const h = frontBunker(s);
                u.x -= u.speed; u.moving = true;
                if (h && Math.abs(cx(u) - hutDoor(h)) < 4) {
                    s.aiCredits += Math.round(CONVOY.cash * threat(s));
                    h.hp = Math.min(HUT_HP[h.level], h.hp + CONVOY.repair);
                    text(s, hutDoor(h), GROUND_Y - h.h - 60, 'ENEMY SUPPLIES DELIVERED', '#f66');
                    s.units.splice(i, 1); continue;
                }
                if (u.x < 160) { s.units.splice(i, 1); continue; }
                continue;
            }
            const target = findTarget(s, u);
            if (u.fixed) {
                u.moving = false;
                const ta = target ? Math.atan2(target.y - u.y, target.x - ux) : -Math.PI / 2;
                u.angle += (ta - u.angle) * 0.12;
            } else if (u.ai && u.type === 'tank') {
                // Patrol
                u.x += u.vx;
                if (u.x < 200 || u.x + u.width > WORLD_WIDTH - 30) u.vx *= -1;
                if (rnd(s) < 0.003) u.vx *= -1;
                u.dir = sign(u.vx);
                u.moving = true;
                const ta = target ? (target.kind === 'heli' ? Math.atan2(target.y - u.y, target.x - ux) : (target.x < ux ? Math.PI : 0)) : -Math.PI / 2;
                u.angle += (ta - u.angle) * 0.1;
                // Run over hostages caught in the open
                s.hostages.forEach(h => { if (h.state === 'running' && Math.abs(h.x - ux) < 14) killHostage(s, h, 'CRUSHED'); });
            } else {
                const dir = marchDir(s, u.team), eb = enemyBase(s, u.team);
                let stopX = eb ? (dir === 1 ? eb.x - 36 - u.width : eb.x + eb.width + 36) : (dir === 1 ? WORLD_WIDTH - 60 : 60);
                const owner = playerByTeam(s, u.team);
                if (owner && owner.rally !== null) stopX = dir === 1 ? Math.min(stopX, owner.rally - u.width / 2) : Math.max(stopX, owner.rally - u.width / 2);
                if (target) {
                    u.moving = false; u.dir = target.x < ux ? -1 : 1;
                    const ta = Math.atan2(target.y - (u.y + 4), target.x - ux);
                    u.angle += (ta - u.angle) * 0.15;
                } else {
                    u.moving = dir === 1 ? u.x < stopX : u.x > stopX;
                    u.dir = dir;
                    u.angle += ((dir === 1 ? 0 : Math.PI) - u.angle) * 0.15;
                    if (u.moving) u.x = dir === 1 ? Math.min(stopX, u.x + u.speed) : Math.max(stopX, u.x - u.speed);
                }
            }
            if (target && target.kind === 'coax') {
                // keep the barrel level toward the chopper and stop to rake it
                if (--u.coaxTimer <= 0) {
                    const dir = target.x < ux ? -1 : 1;
                    s.shells.push({ team: u.team, x: ux + dir * 14, y: u.y + 4, vx: dir * 6, vy: 0, width: 5, height: 2, dmg: Math.round(COAX.dmg * threat(s)), life: 30, kind: 'rifle' });
                    u.coaxTimer = COAX.rate + Math.floor(rnd(s) * 10);
                    snd(s, 'rifle', ux);
                }
            }
            u.fireTimer--;
            const jam = u.type === 'drone' ? jammedBy(s, u) : null;
            u.jammed = !!jam;
            if (jam) {
                u.fireTimer = Math.max(u.fireTimer, 20);
                if (s.frame % 30 === 0) { damageUnit(s, i, 2, { player: jam, direct: false }, 'JAMMED'); if (s.units[i] !== u) continue; }
            }
            if (target && target.kind !== 'coax' && u.fireTimer <= 0) {
                fireAt(s, u, target);
                if (u.type === 'aa') u.fireTimer = (u.sam ? 2.5 : 1) * Math.max(40, AA.fireRate - s.wave * 4) + rand(s, 0, 20);
                else if (u.ai) u.fireTimer = (target.kind === 'heli' ? Math.max(50, 160 - s.wave * 12) + rand(s, 0, 40) : Math.max(45, 120 - s.wave * 8) + rand(s, 0, 30));
                else u.fireTimer = UNITS[u.type].fireRate + rand(s, 0, 15);
            }
            // Tanks crush enemy soldiers
            if (u.type === 'soldier') {
                for (const o of s.units) {
                    if (hostile(s, o.team, u.team) && o.type === 'tank' && overlap(o, u)) { killUnit(s, i, 'CRUSHED'); break; }
                }
            }
        }
        updateGarrisons(s);
        if (s.mode !== 'versus') updateAiEconomy(s);
        updateBalloons(s);
    }
    // The computer earns credits every frame (faster on later waves and in co-op) and buys the
    // same units the player can, from its base, while it still stands. Spending is paced so it
    // builds a stream of reinforcements rather than a single rush.
    function updateAiEconomy(s) {
        const eb = s.bases[1];
        if (eb.destroyed) return;
        s.aiCredits = Math.min(s.aiCredits + (0.09 + s.wave * 0.035) * threat(s) * (s.mode === 'coop' ? 1.35 : 1) * (commandPhase(s) ? AI_COMMAND_INCOME : 1), Math.round((600 + 300 * s.wave) * threat(s)));
        if (s.wave >= CONVOY.wave && --s.convoyTimer <= 0) {
            s.convoyTimer = CONVOY.every;
            const h = frontBunker(s);
            if (h && h.x < eb.x - 300 && s.units.filter(u => u.type === 'truck').length < CONVOY.max) {
                s.units.push(makeTruck(s, eb.x - 40));
                text(s, eb.x - 40, GROUND_Y - 50, 'ENEMY SUPPLY TRUCK', '#fc6', true);
            }
        }
        if (++s.aiThink < 45) return;
        s.aiThink = 0;
        const tanks = s.units.filter(u => u.ai && u.type === 'tank').length;
        const soldiers = s.units.filter(u => u.ai && u.type === 'soldier').length
            + s.huts.reduce((n, h) => n + (h.garrison && h.garrison.team === AI ? h.garrison.count : 0), 0);
        const quota = aiQuota(s), tankCap = quota.tank, soldierCap = quota.soldier;
        // The enemy researches too: rocket teams from wave 5, drones from wave 8
        const rpgs = s.units.filter(u => u.ai && u.type === 'rpg').length, drones = s.units.filter(u => u.ai && u.type === 'drone').length;
        const techPick = s.wave >= ENEMY_TECH.drone && drones < quota.drone && rnd(s) < 0.25 ? 'drone'
            : s.wave >= ENEMY_TECH.rpg && rpgs < quota.rpg && rnd(s) < 0.3 ? 'rpg' : null;
        if (techPick && s.aiCredits >= UNITS[techPick].cost) {
            s.aiCredits -= UNITS[techPick].cost; s.aiSpent += UNITS[techPick].cost;
            const u = makeTech(s, { team: AI, upgrades: {} }, techPick, eb.x - 24, -1);
            u.ai = true; u.vet = Math.sqrt(threat(s)); u.health = u.maxHealth = Math.round(UNITS[techPick].health * u.vet);
            s.units.push(u);
            text(s, eb.x - 20, GROUND_Y - (techPick === 'drone' ? 150 : 50), techPick === 'drone' ? 'ENEMY DRONE' : 'ENEMY ROCKET TEAM', '#f66');
            return;
        }
        const wantSoldier = soldierCap > soldiers && (tanks >= tankCap || rnd(s) < 0.35);
        if (wantSoldier && s.aiCredits >= UNITS.soldier.cost) {
            s.aiCredits -= UNITS.soldier.cost; s.aiSpent += UNITS.soldier.cost;
            const sol = makeSoldier(s, AI, eb.x - 20, -1); sol.ai = true;
            s.units.push(sol);
            text(s, eb.x - 20, GROUND_Y - 50, 'ENEMY INFANTRY', '#f66');
        } else if (tanks < tankCap && s.aiCredits >= UNITS.tank.cost) {
            s.aiCredits -= UNITS.tank.cost; s.aiSpent += UNITS.tank.cost;
            s.units.push(makeTank(s, AI, eb.x - 30, -(0.8 + s.wave * 0.15)));
            parts(s, eb.x - 20, GROUND_Y - 10, 6, { speed: 1, colors: ['#888', '#aaa'], size: 5, life: 30, up: 0.5 });
            text(s, eb.x - 20, GROUND_Y - 50, 'ENEMY ARMOUR', '#f66');
        }
    }
    // Garrisoned huts raise a tethered weather balloon: an enemy chopper that flies into it is badly
    // damaged and the balloon bursts. Shooting the balloon pops it; the hut raises another later.
    function updateBalloons(s) {
        s.huts.forEach(h => {
            if (h.balloonTimer > 0) h.balloonTimer--;
            if (!h.garrison || h.balloonTimer > 0 || s.balloons.some(b => b.hut === h)) return;
            s.balloons.push({ hut: h, team: h.garrison.team, x: hutDoor(h) + 10, y: GROUND_Y - h.h - 20, targetY: GROUND_Y - 120 - rand(s, 0, 110), anim: 0, width: 22, height: 22 });
            text(s, hutDoor(h), GROUND_Y - h.h - 50, 'BALLOON RAISED', h.garrison.team === AI ? '#f66' : '#9cf');
        });
        for (let i = s.balloons.length - 1; i >= 0; i--) {
            const b = s.balloons[i];
            b.anim++;
            if (!s.huts.includes(b.hut) || !b.hut.garrison) { s.balloons.splice(i, 1); continue; }
            b.team = b.hut.garrison.team;
            if (b.y > b.targetY) b.y = Math.max(b.targetY, b.y - 0.45);
            b.x = hutDoor(b.hut) + 10 + tri(b.anim, 240) * 6;
            const box = { x: b.x - 11, y: b.y - 11, width: 22, height: 22 };
            let popped = false;
            for (const c of choppers(s)) {
                if (!hostile(s, c.team, b.team) || !overlap(c, box)) continue;
                const hp = c.health, inv = c.invuln;
                damageChopper(s, c, 70, null, 'BALLOON TETHER');
                const hit = c.team === AI ? c.health < hp : (c.invuln === 40 && inv !== 40);
                if (!hit) continue;
                if (c.team !== AI) { c.vx *= -0.5; c.vy = 2; }
                popped = true; break;
            }
            if (popped) popBalloon(s, i, null);
        }
    }
    function popBalloon(s, i, by) {
        const b = s.balloons[i];
        parts(s, b.x, b.y, 12, { speed: 2.5, colors: ['#ddd', '#f66', '#fff'], size: 3, life: 25 });
        snd(s, 'hit', b.x);
        b.hut.balloonTimer = 720;
        if (by) { award(s, by, 25, b.x, b.y - 14, 0); if (by.stats) by.stats.balloons++; }
        s.balloons.splice(i, 1);
    }
    // A soldier reaching a hut door moves in. Friendly huts fill up to a cap; enemy-held huts are
    // stormed one defender per attacker. Garrisoned soldiers cannot be hurt by anything else.
    // Pay to build up a house your troops hold (works anywhere on the map)
    function fortify(s, p, i) {
        const h = s.huts[i];
        if (!h || h.ruined || !h.garrison || h.garrison.team !== p.team || !p.alive) return false;
        const x = hutDoor(h), y = GROUND_Y - h.h - 30;
        if (h.level >= FORT.max) { text(s, x, y, 'FULLY FORTIFIED', '#fc6'); snd(s, 'denied', x, p.team); return false; }
        const cost = FORT.cost[h.level + 1];
        if (p.credits < cost) { text(s, x, y, 'NEED $' + cost, '#f66'); snd(s, 'denied', x, p.team); return false; }
        p.credits -= cost; h.level++; h.hp = HUT_HP[h.level]; h.troopTimer = Math.min(h.troopTimer, BUNKER_TROOPS[h.level]);
        text(s, x, y, ['', 'BUNKER BUILT', 'AA GUN INSTALLED', 'FORTRESS BUILT', 'CITADEL BUILT'][h.level], '#8f8', true);
        snd(s, 'deploy', x, p.team);
        return true;
    }
    function damageHut(s, h, dmg, owner) {
        h.hp -= dmg;
        parts(s, hutDoor(h), GROUND_Y - h.h / 2, 8, { speed: 2, colors: ['#b08050', '#888', '#ff0'], size: 3, life: 25 });
        if (h.hp <= 0) {
            h.hp = 0; h.garrison = null; h.ruined = true; h.level = 0;
            explosion(s, hutDoor(h), GROUND_Y - 14, true);
            if (owner) award(s, owner, 200, hutDoor(h), GROUND_Y - h.h - 30, 30, true);
            else text(s, hutDoor(h), GROUND_Y - h.h - 30, 'BUNKER LOST', '#f66', true);
        }
    }
    function tryEnterHut(s, i) {
        const u = s.units[i], ux = cx(u);
        for (const h of s.huts) {
            if (Math.abs(ux - hutDoor(h)) > 6) continue;
            // Ruins: the first friendly soldier to arrive rebuilds the house and holds it
            if (h.ruined) {
                h.ruined = false; h.level = 0; h.hp = HUT_HP[0]; h.garrison = { team: u.team, count: 1 };
                text(s, hutDoor(h), GROUND_Y - h.h - 30, 'HOUSE REBUILT', u.ai ? '#f66' : '#8f8');
                snd(s, 'deploy', hutDoor(h));
                s.units.splice(i, 1);
                return true;
            }
            const g = h.garrison;
            // The computer does not seize an empty hut while its hostages are still waiting there
            if (!g && u.ai && s.hostages.some(o => (o.state === 'waiting' || o.state === 'running') && !o.flee && hutOf(s, o.x) === h)) return false;
            if (!g) {
                h.garrison = { team: u.team, count: 1 };
                text(s, hutDoor(h), GROUND_Y - h.h - 30, 'HUT SECURED', u.ai ? '#f66' : '#8f8');
                snd(s, 'pickup', hutDoor(h));
            } else if (!hostile(s, g.team, u.team)) {
                if (g.count < (u.ai ? aiGarrisonCap(s) : GARRISON_CAP.player)) g.count++;
                else {
                    // Full house: extra soldiers fortify it (house, then bunker, then bunker with AA gun)
                    const top = u.ai ? (s.wave >= 6 ? 2 : s.wave >= 4 ? 1 : 0) : 2;
                    if (h.level >= top) return false; // nothing left to build: march on
                    h.level++; h.hp = HUT_HP[h.level]; h.troopTimer = BUNKER_TROOPS[h.level];
                    text(s, hutDoor(h), GROUND_Y - h.h - 30, h.level === 1 ? 'BUNKER BUILT' : 'AA GUN INSTALLED', u.ai ? '#f66' : '#8f8', true);
                    snd(s, 'deploy', hutDoor(h));
                }
            } else {
                g.count--;
                parts(s, hutDoor(h), GROUND_Y - 16, 10, { speed: 2, colors: ['#ff0', '#f80', '#fff'], size: 3, life: 20 });
                snd(s, 'rifle', hutDoor(h)); snd(s, 'hit', hutDoor(h));
                if (g.count <= 0) { h.garrison = null; text(s, hutDoor(h), GROUND_Y - h.h - 30, 'HUT CLEARED', u.ai ? '#f66' : '#8f8'); }
                else text(s, hutDoor(h), GROUND_Y - h.h - 30, 'STORMED  ' + g.count + ' LEFT', '#fc6');
            }
            s.units.splice(i, 1);
            return true;
        }
        return false;
    }
    function updateGarrisons(s) {
        s.huts.forEach(h => {
            const g = h.garrison;
            if (!g) return;
            // Roof AA gun: aimed flak at hostile choppers
            if (h.level >= 2 && --h.aaTimer <= 0) {
                const dr = hutDoor(h), gy = GROUND_Y - h.h - 8;
                let prey = null, pd = AA.range;
                choppers(s).forEach(c => { if (!hostile(s, c.team, g.team)) return; const m = dist(cx(c) - dr, cy(c) - gy); if (m < pd && cy(c) < gy) { pd = m; prey = c; } });
                if (prey) {
                    s.shells.push({ team: g.team, x: dr, y: gy, vx: (cx(prey) - dr) / pd * 5.5, vy: (cy(prey) - gy) / pd * 5.5, width: 7, height: 7, dmg: Math.round(AA.dmg * threat(s)), life: 140, kind: 'aa' });
                    snd(s, 'enemyShoot', dr);
                    h.aaTimer = AA.fireRate - (h.level - 2) * 18;
                } else h.aaTimer = 10;
            }
            // Mortar: arcing rounds at the nearest enemy ground unit, led to where it will be
            if (h.level >= MORTAR.level) {
                h.mortarTimer = (h.mortarTimer || MORTAR.reload[h.level]) - 1;
                if (h.mortarTimer <= 0) {
                    const dr = hutDoor(h);
                    let prey = null, pd = MORTAR.range;
                    s.units.forEach(u => { if (!hostile(s, u.team, g.team)) return; const m = Math.abs(cx(u) - dr); if (m < pd && m > 40) { pd = m; prey = u; } });
                    if (prey) {
                        const T = MORTAR.flight, y0 = GROUND_Y - h.h - 14, tx = cx(prey) + (prey.moving ? prey.vx || (prey.dir * prey.speed) : 0) * T;
                        s.bombs.push({ team: g.team, x: dr, y: y0, vx: (tx - dr) / T, vy: (GROUND_Y - 4 - y0 - 0.14 * T * (T + 1)) / T, mortar: true });
                        parts(s, dr, y0, 5, { speed: 1, colors: ['#ccc', '#ff0'], size: 3, life: 20, up: 1 });
                        snd(s, 'bomb', dr);
                        h.mortarTimer = MORTAR.reload[h.level];
                    } else h.mortarTimer = 20;
                }
            }
            // Field hospital: wounded friendly troops near a held bunker heal up
            if (h.level >= 1 && s.frame % FIELD_HOSPITAL.every === 0) s.units.forEach(u => { if (!hostile(s, u.team, g.team) && u.type !== 'truck' && !u.fixed && u.health < u.maxHealth && Math.abs(cx(u) - hutDoor(h)) < FIELD_HOSPITAL.range) u.health = Math.min(u.maxHealth, u.health + FIELD_HOSPITAL.heal); });
            // Territory: held bunkers pay their owner
            if (h.level >= 1 && !h.ruined && s.frame % TERRITORY.every === 0) {
                const pay = Math.round(TERRITORY.pay[h.level] * threat(s));
                if (g.team === AI) s.aiCredits += pay;
                else { const owner = s.players.find(q => q.team === g.team && q.alive) || s.players.find(q => q.team === g.team); if (owner) { owner.credits += pay; text(s, hutDoor(h), GROUND_Y - h.h - 60, '+$' + pay, '#8f8'); } }
            }
            // Held bunkers muster a free soldier now and then, who marches on toward the enemy
            if (h.level >= 1 && !h.ruined && --h.troopTimer <= 0) {
                h.troopTimer = BUNKER_TROOPS[h.level];
                const ai = g.team === AI;
                const room = ai ? s.units.filter(u => u.ai && u.type === 'soldier').length < 10 : fielded(s, g.team) < allyCap(s);
                if (room) {
                    const dir = marchDir(s, g.team), sol = makeSoldier(s, g.team, hutDoor(h) + dir * 22 - UNITS.soldier.width / 2, dir);
                    sol.ai = ai;
                    s.units.push(sol);
                    text(s, hutDoor(h), GROUND_Y - h.h - 30, ai ? 'ENEMY REINFORCEMENT' : 'REINFORCEMENT', ai ? '#f66' : '#8f8');
                    snd(s, 'deploy', hutDoor(h), g.team);
                }
            }
            if (h.fireTimer > 0) { h.fireTimer--; return; }
            const door = hutDoor(h);
            let best = null, bestD = GARRISON_RANGE;
            s.units.forEach(u => { if (!hostile(s, u.team, g.team)) return; const d = Math.abs(cx(u) - door); if (d < bestD) { bestD = d; best = u; } });
            if (!best) return;
            const dir = cx(best) < door ? -1 : 1;
            s.shells.push({ team: g.team, x: door + dir * 10, y: GROUND_Y - h.h + 14, vx: dir * 6, vy: 0.35, width: 5, height: 2, dmg: UNITS.soldier.dmg, life: 40, kind: 'rifle' });
            fx(s, { t: 'p', x: door + dir * 12, y: GROUND_Y - h.h + 14, n: 2, o: { speed: 1.5, colors: ['#ffa'], size: 2, life: 6 } });
            snd(s, 'rifle', door);
            h.fireTimer = Math.max(18, Math.round(70 / g.count / (h.level >= 1 ? 1.5 : 1)));
        });
    }
    function killUnit(s, i, why, killer) {
        const u = s.units[i];
        if (!u) return;
        if (u.type === 'truck') {
            explosion(s, cx(u), cy(u), true);
            if (killer && killer.player) { award(s, killer.player, CONVOY.pts, cx(u), u.y - 20, CONVOY.bounty, true); dropPickup(s, cx(u), u.y, 'credits'); }
            s.units.splice(i, 1);
            return;
        }
        if (u.type === 'tank' || u.type === 'aa') explosion(s, cx(u), cy(u), u.type === 'aa');
        else parts(s, u.x + 4, GROUND_Y - 10, 8, { speed: 2, colors: [u.ai ? '#f88' : '#8c8', '#fff'], size: 3, life: 30, gravity: 0.1 });
        if (u.type === 'tank' && killer) maybeDrop(s, cx(u), u.y, u.ai ? 0.3 : 0.2);
        if (u.type === 'aa' && killer) dropPickup(s, cx(u), u.y, 'bombs');
        if (killer && u.ai && killer.player && killer.player.stats) killer.player.stats[u.type === 'tank' ? 'tanks' : u.type === 'aa' ? 'aa' : 'soldiers']++;
        if (killer) {
            const byPlayerShot = killer.direct;
            const pts = u.ai ? (byPlayerShot ? killer.pts : 50) : (u.type === 'tank' ? 150 : 40);
            const cash = u.ai ? (byPlayerShot ? 30 : 20) : (u.type === 'tank' ? 40 : 10);
            if (byPlayerShot) award(s, killer.player, pts, cx(u), u.y - 10, cash);
            else if (!(u.ai && camping(s, killer.player))) { killer.player.score += pts; killer.player.credits += cash; text(s, cx(u), u.y - 10, '+' + pts + ' +$' + cash, '#fff'); }
        } else if (!u.ai) {
            text(s, cx(u), u.y - 14, (why ? why + ' - ' : '') + UNITS[u.type].name + ' LOST', '#f88');
        }
        s.units.splice(i, 1);
    }
    // killer: { player, direct: bool, pts } for kills credited to a player
    function damageUnit(s, i, amount, killer, why) {
        const u = s.units[i];
        if (!u) return;
        u.health -= amount;
        parts(s, cx(u), u.y + 8, 3, { speed: 1.5, colors: ['#ff0', '#fff'], size: 2, life: 15 });
        if (u.health <= 0) killUnit(s, i, why, killer);
    }
    // Battlefield promotions: player troops that score kills rank up (tougher, harder-hitting, healed)
    function promote(s, u) {
        u.kills = (u.kills || 0) + 1;
        const rank = PROMOTE.at.filter(k => u.kills >= k).length;
        if (rank > (u.rank || 0)) {
            u.rank = rank; u.vet = (u.vet || 1) * PROMOTE.boost;
            u.maxHealth = Math.round(u.maxHealth * PROMOTE.boost); u.health = u.maxHealth;
            text(s, cx(u), u.y - 16, PROMOTE.names[rank - 1] + '!', '#ffd23f');
            parts(s, cx(u), u.y, 10, { speed: 1.5, colors: ['#ffd23f', '#fff'], size: 2, life: 30, up: 1 });
        }
    }
    function playerByTeam(s, team) { return s.players[team] || null; }
    function dropPickup(s, x, y, type) {
        s.pickups.push({ type, x, y: Math.min(y, GROUND_Y - 14), vy: -1.5, life: 900, bob: 0 });
    }
    function maybeDrop(s, x, y, chance) {
        if (rnd(s) >= chance) return;
        dropPickup(s, x, y, pick(s, ['health', 'bombs', 'credits', 'credits']));
    }
    function updatePickups(s) {
        if (s.mode !== 'versus' && s.wave >= SUPPLY.wave && --s.supplyTimer <= 0) {
            s.supplyTimer = SUPPLY.every;
            const x = Math.round(WORLD_WIDTH * rand(s, 0.3, 0.7));
            s.pickups.push({ type: 'supply', x, y: -20, vy: 0, life: SUPPLY.life, bob: 0, chute: true });
            text(s, x, 60, 'SUPPLY DROP', PICKUPS.supply.color, true);
            snd(s, 'pickup', x);
        }
        for (let i = s.pickups.length - 1; i >= 0; i--) {
            const k = s.pickups[i];
            k.vy += 0.15; if (k.chute) k.vy = Math.min(k.vy, SUPPLY.fall); k.y += k.vy; k.bob++;
            if (k.y > GROUND_Y - 14) { k.y = GROUND_Y - 14; k.vy = 0; k.chute = false; }
            if (--k.life <= 0) { s.pickups.splice(i, 1); continue; }
            if (k.type === 'supply' && !k.chute && s.units.some(u => u.ai && u.type !== 'truck' && Math.abs(cx(u) - k.x) < 12)) {
                s.aiCredits += Math.round(PICKUPS.supply.amount * threat(s));
                text(s, k.x, k.y - 30, 'ENEMY SEIZED THE SUPPLIES', '#f66', true);
                s.pickups.splice(i, 1); continue;
            }
            const box = { x: k.x - 7, y: k.y - 7, width: 14, height: 14 };
            for (const p of s.players) {
                if (!p.alive || !overlap(p, box)) continue;
                const def = PICKUPS[k.type];
                if (k.type === 'health') { p.health = Math.min(p.maxHealth, p.health + def.amount); text(s, cx(p), p.y - 24, '+' + def.amount + ' HULL', def.color); }
                else if (k.type === 'bombs') { p.bombs = p.maxBombs; text(s, cx(p), p.y - 24, 'BOMBS REARMED', def.color); }
                else if (k.type === 'supply') {
                    p.health = p.maxHealth; p.bombs = p.maxBombs; p.aam = aamMax(p);
                    earn(s, p, Math.round(def.amount * threat(s)), cx(p), p.y - 40);
                    text(s, cx(p), p.y - 24, 'SUPPLIES! REPAIRED AND REARMED', def.color, true);
                }
                else { earn(s, p, def.amount, cx(p), p.y - 24); }
                parts(s, k.x, k.y, 10, { speed: 2, colors: [def.color, '#fff'], size: 3, life: 20 });
                snd(s, 'pickup', cx(p), p.team);
                s.pickups.splice(i, 1);
                break;
            }
        }
    }

    // ---------------------------------------------------------------------
    // AI helicopter (solo)
    // ---------------------------------------------------------------------
    function updateAiHeli(s) {
        const a = s.ai, eb = s.bases[1];
        if (!a.alive) {
            if (a.respawn > 0 && !eb.destroyed) { a.respawn--; if (a.respawn === 0) spawnAiHeli(s); }
            return;
        }
        const p = nearestPlayer(s, a.x) || s.players[0];
        const dx = p.x - a.x, dy = p.y - a.y, d = Math.abs(dx);
        let targetX, raid = null;
        // No pilot nearby: raid the player's bunker closest to the enemy base
        if (!(d < 480 && p.alive) && a.mode !== 3) s.huts.forEach((h, i) => { if (!h.ruined && h.level >= 1 && h.garrison && h.garrison.team !== AI && (!raid || hutDoor(h) > hutDoor(raid.h))) raid = { h, i }; });
        if (raid) {
            const hx = hutDoor(raid.h);
            targetX = hx + 170; a.y += (GROUND_Y - 150 - a.y) * 0.03;
        } else if (d < 480 && p.alive) {
            targetX = p.x - sign(dx || 1) * 150;
            a.y += clamp(dy, -1.6, 1.6) * 0.8;
        } else {
            const patrolL = eb.x - 320, patrolR = eb.x + 40;
            if (a.x < patrolL) a.patrolDir = 1;
            if (a.x > patrolR) a.patrolDir = -1;
            targetX = a.x + a.patrolDir * 200;
            a.y += (110 + tri(s.frame, 377) * 20 - a.y) * 0.03;
        }
        // Tactics: 0 hunt, 1 strafe a landed pilot, 2 jink out of the line of fire, 3 retreat to repair
        if (a.modeTimer > 0) a.modeTimer--;
        if (a.mode === 2 && a.modeTimer === 0) a.mode = 0;
        if (a.mode !== 2 && s.frame % 20 === 0) {
            const facing = p.alive && sign(a.x - p.x) === p.dir && Math.abs(cy(a) - cy(p)) < 14 && d < 420;
            if (a.health < a.maxHealth * 0.35 && !a.repaired && !eb.destroyed) a.mode = 3;
            else if (facing && s.frame - a.lastEvade > 150) { a.mode = 2; a.modeTimer = 60; a.lastEvade = s.frame; a.evadeDir = rnd(s) < 0.5 ? -1 : 1; }
            else a.mode = p.alive && p.landed && p.carrying < MAX_CARRY && d < 900 ? 1 : 0;
        }
        if (a.mode === 1) { targetX = p.x - sign(dx || 1) * 120; a.y += (GROUND_Y - 110 - a.y) * 0.04; }
        else if (a.mode === 2) a.y += a.evadeDir * 2.2;
        else if (a.mode === 3) {
            targetX = eb.x - 40; a.y += (90 - a.y) * 0.04;
            if (Math.abs(a.x - targetX) < 60) {
                a.health = Math.min(a.maxHealth, a.health + Math.ceil(a.maxHealth / 600));
                if (a.health >= a.maxHealth * 0.7) { a.repaired = true; a.mode = 0; }
            }
        }
        const desiredVx = clamp((targetX - a.x) * 0.05, -a.speed, a.speed);
        a.vx += (desiredVx - a.vx) * 0.06;
        a.x += a.vx;
        a.x = clamp(a.x, 150, WORLD_WIDTH - a.width);
        a.y = clamp(a.y, 26, GROUND_Y - 70);
        if (Math.abs(a.vx) > 0.3) a.dir = a.vx < 0 ? -1 : 1;
        a.tilt += ((a.vx / a.speed) * 0.2 - a.tilt) * 0.1;
        a.shootCooldown--;
        if (raid && a.shootCooldown <= 0 && Math.abs(cx(a) - hutDoor(raid.h)) < 300) {
            const sx = cx(a), sy = cy(a), tx = hutDoor(raid.h), ty = GROUND_Y - raid.h.h / 2, mag = dist(tx - sx, ty - sy) || 1;
            s.shells.push({ team: AI, x: sx, y: sy, vx: (tx - sx) / mag * 6, vy: (ty - sy) / mag * 6, width: 7, height: 7, dmg: Math.round((a.boss ? 24 : 12) * threat(s)), life: 200, kind: 'heli', hut: raid.i });
            a.shootCooldown = Math.max(40, 80 - s.wave * 4);
            snd(s, 'enemyShoot', sx);
            if (s.frame - (a.raidWarn || -9999) > 600) { a.raidWarn = s.frame; text(s, tx, GROUND_Y - raid.h.h - 60, 'BUNKER UNDER AIR ATTACK', '#f66', true); }
        } else if (a.shootCooldown <= 0 && d < (a.boss ? 460 : 380) && p.alive) {
            const sx = cx(a), sy = cy(a), tx = cx(p) + p.vx * 10, ty = cy(p);
            const mag = dist(tx - sx, ty - sy) || 1;
            if (a.boss && a.burst > 0) {
                // Rocket salvo: slower, heavier, slightly spread
                a.burst--;
                const sp = 4.5, spread = (a.burst - 1) * 0.08;
                const vx = (tx - sx) / mag * sp, vy = (ty - sy) / mag * sp;
                s.shells.push({ team: AI, x: sx + a.dir * 20, y: sy + 8, vx: vx - vy * spread, vy: vy + vx * spread, width: 9, height: 9, dmg: 30, life: 160, kind: 'rocket' });
                a.shootCooldown = a.burst > 0 ? 7 : Math.max(60, 120 - s.wave * 5);
                snd(s, 'bomb', sx);
            } else if (s.wave >= 6 && s.frame - (a.lastMissile || -9999) > Math.max(240, 600 - s.wave * 30)) {
                // Later waves: the gunship looses a homing missile now and then
                a.lastMissile = s.frame;
                s.shells.push({ team: AI, x: sx, y: sy + 8, vx: a.dir * 2, vy: 0.5, width: 9, height: 9, dmg: Math.round(26 * threat(s)), life: 240, kind: 'missile' });
                a.shootCooldown = 40;
                snd(s, 'bomb', sx);
            } else {
                const sp = 6;
                s.shells.push({ team: AI, x: sx, y: sy, vx: (tx - sx) / mag * sp, vy: (ty - sy) / mag * sp, width: 7, height: 7, dmg: Math.round(18 * threat(s)), life: 200, kind: 'heli' });
                a.shootCooldown = Math.max(35, 75 - s.wave * 5);
                if (a.boss && rnd(s) < 0.5) { a.burst = 3; a.shootCooldown = 20; }
                snd(s, 'enemyShoot', sx);
            }
        }
        if (a.health < a.maxHealth * 0.35 && s.frame % 5 === 0) parts(s, cx(a) + rand(s, -6, 6), a.y + 6, 1, { speed: 0.3, colors: ['#444'], size: 5, life: 40, up: 0.8 });
    }
    function damageChopper(s, c, amount, by, why) {
        // c is a player or the AI heli; `by` is the player responsible (or null)
        if (c.team === AI) {
            const a = s.ai;
            if (!a.alive) return;
            a.health -= amount;
            parts(s, cx(a), cy(a), 5, { speed: 2, colors: ['#ff0', '#fff'], size: 3, life: 18 });
            if (a.health <= 0) {
                a.alive = false;
                a.respawn = Math.max(420, 1000 - s.wave * 80) * (a.boss ? 2 : 1);
                explosion(s, cx(a), cy(a), true);
                if (a.boss) { explosion(s, cx(a) - 30, cy(a) + 10, false); explosion(s, cx(a) + 30, cy(a) - 10, false); }
                if (by) { if (by.stats) by.stats[a.boss ? 'bosses' : 'helis']++; award(s, by, Math.round((a.boss ? 1500 : 500) * (a.mode === 3 ? 1.5 : 1)), cx(a), a.y - 20, 0, true); earn(s, by, a.boss ? 300 : 120, cx(a), a.y - 40); }
                dropPickup(s, cx(a), cy(a), 'credits');
                if (a.boss) { dropPickup(s, cx(a) - 30, cy(a), 'health'); dropPickup(s, cx(a) + 30, cy(a), 'bombs'); }
                else maybeDrop(s, cx(a) + 20, cy(a), 0.5);
            }
        } else damagePlayer(s, c, amount, why);
    }

    // ---------------------------------------------------------------------
    // Bases
    // ---------------------------------------------------------------------
    function damageBase(s, b, amount, x, y, by) {
        if (b.destroyed) return;
        b.health -= amount;
        parts(s, x, y, 4, { speed: 2, colors: ['#ff0', '#999'], size: 3, life: 18 });
        if (b.health <= 0) {
            b.health = 0; b.destroyed = true;
            explosion(s, cx(b), cy(b), true);
            explosion(s, cx(b) - 40, cy(b) + 10, false);
            explosion(s, cx(b) + 40, cy(b) + 10, false);
            fx(s, { t: 'shake', v: 18 });
            if (s.mode !== 'versus') {
                s.players.forEach(p => { p.score += 1000; earn(s, p, 300); text(s, cx(p), p.y - 30, 'ENEMY BASE DESTROYED!', '#ff0', true); });
                text(s, cx(b), b.y - 40, 'ENEMY BASE DESTROYED +1000 +$300', '#ff0', true);
            } else {
                const winner = s.players.find(p => p.team !== b.team);
                winner.score += 2000;
                endMatch(s, winner.id, 'BASE DESTROYED');
            }
        }
    }
    function endMatch(s, winner, reason) {
        if (s.status === 'over') return;
        s.status = 'over'; s.statusTimer = 0; s.winner = winner; s.endReason = reason;
        snd(s, 'dropoff');
    }

    // ---------------------------------------------------------------------
    // Projectiles
    // ---------------------------------------------------------------------
    function explodeBomb(s, b, x, y) {
        explosion(s, x, y, false);
        const owner = playerByTeam(s, b.team);
        if (b.mortar) { // mortar round: hurts enemy ground units only
            for (let i = s.units.length - 1; i >= 0; i--) {
                const u = s.units[i];
                if (hostile(s, u.team, b.team) && Math.abs(cx(u) - x) < MORTAR.radius) damageUnit(s, i, Math.round(MORTAR.dmg * threat(s)), owner ? { player: owner, direct: false } : null);
            }
            return;
        }
        for (let i = s.units.length - 1; i >= 0; i--) {
            const u = s.units[i];
            const friendly = !hostile(s, u.team, b.team);
            if (dist(cx(u) - x, cy(u) - y) < (friendly ? 44 : 48)) {
                if (friendly) damageUnit(s, i, 60, null, 'FRIENDLY FIRE');
                else damageUnit(s, i, u.ai ? 999 : 80, owner ? { player: owner, direct: true, pts: 150 } : null);
            }
        }
        choppers(s).forEach(c => {
            if (!hostile(s, c.team, b.team)) { if (dist(cx(c) - x, cy(c) - y) < 45) damagePlayer(s, c, 20, c.team === b.team ? 'TOO LOW' : 'FRIENDLY FIRE'); }
            else if (dist(cx(c) - x, cy(c) - y) < 50) damageChopper(s, c, 90, owner, 'BOMBED');
        });
        s.hostages.forEach(h => { if ((h.state === 'waiting' || h.state === 'running') && Math.abs(h.x - x) < 30) killHostage(s, h, 'FRIENDLY FIRE'); });
        // Bombs batter enemy-held houses and bunkers; when one falls its garrison dies and ruins remain
        s.huts.forEach(h => {
            if (!h.garrison || !hostile(s, h.garrison.team, b.team) || Math.abs(hutDoor(h) - x) > 50) return;
            damageHut(s, h, 60, owner);
        });
        const eb = enemyBase(s, b.team);
        if (eb && dist(cx(eb) - x, cy(eb) - y) < 80) damageBase(s, eb, 60, x, y, owner);
    }
    function updateProjectiles(s) {
        // Machine-gun bullets
        for (let i = s.bullets.length - 1; i >= 0; i--) {
            const b = s.bullets[i], owner = b.owner !== undefined && s.players[b.owner] ? s.players[b.owner] : playerByTeam(s, b.team);
            b.x += b.vx; b.life--;
            let hit = b.life <= 0 || b.x < 0 || b.x > WORLD_WIDTH;
            if (!hit) for (let j = s.units.length - 1; j >= 0; j--) {
                const u = s.units[j];
                if (hostile(s, u.team, b.team) && overlap(u, b)) {
                    // Armour: the machine gun drops infantry outright but only chips tanks; bombs are the anti-tank tool
                    const gunDmg = UPGRADES.gun.dmg[owner ? owner.upgrades.gun : 0];
                    const dmg = u.type === 'aa' ? 12 : u.type === 'soldier' || u.type === 'rpg' ? 999 : u.ai && u.type === 'tank' ? Math.round(gunDmg * 0.45) : 20;
                    if (b.lastHit === u) continue;
                    damageUnit(s, j, dmg, owner ? { player: owner, direct: true, pts: u.type === 'aa' ? 200 : 100 } : null);
                    if (b.pierce > 0) { b.pierce--; b.lastHit = u; continue; }
                    hit = true; break;
                }
            }
            if (!hit) for (const c of choppers(s)) {
                if (hostile(s, c.team, b.team) && overlap(c, b)) { damageChopper(s, c, UPGRADES.gun.dmg[owner ? owner.upgrades.gun : 0], owner); hit = true; break; }
            }
            if (!hit) for (let j = s.balloons.length - 1; j >= 0; j--) {
                const bl = s.balloons[j];
                if (hostile(s, bl.team, b.team) && overlap({ x: bl.x - 11, y: bl.y - 11, width: 22, height: 22 }, b)) { popBalloon(s, j, owner); hit = true; break; }
            }
            if (!hit && s.mode === 'versus') { const eb = enemyBase(s, b.team); if (eb && overlap(eb, b)) { damageBase(s, eb, 3, b.x, b.y, owner); hit = true; } }
            if (hit) s.bullets.splice(i, 1);
        }
        // Shells: tank/soldier/AI-heli fire
        for (let i = s.shells.length - 1; i >= 0; i--) {
            const b = s.shells[i], owner = b.owner !== undefined && s.players[b.owner] ? s.players[b.owner] : playerByTeam(s, b.team);
            if (b.lock && !liveTarget(s, b.lock)) b.lock = null;
            if (b.kind === 'aam') {
                const t = b.lock ? { c: b.lock, d: dist(cx(b.lock) - b.x, cy(b.lock) - b.y) } : nearestAir(s, b.team, b.x, b.y);
                if (t) { const k = b.seek || 0.12; b.vx += ((cx(t.c) - b.x) / (t.d || 1) * AAM.speed - b.vx) * k; b.vy += ((cy(t.c) - b.y) / (t.d || 1) * AAM.speed - b.vy) * k; }
            }
            if (b.kind === 'agm') {
                const t = b.lock ? { c: b.lock, d: dist(cx(b.lock) - b.x, cy(b.lock) - b.y) } : nearestGround(s, b.team, b.x, b.y);
                if (t) { const k = b.seek || 0.12; b.vx += ((cx(t.c) - b.x) / (t.d || 1) * AAM.speed - b.vx) * k; b.vy += ((cy(t.c) - b.y) / (t.d || 1) * AAM.speed - b.vy) * k; }
            }
            if (b.kind === 'missile') {
                const prey = nearestPlayer(s, b.x);
                if (prey) {
                    const mx = cx(prey) - b.x, my = cy(prey) - b.y, m = dist(mx, my) || 1;
                    if (m < 70 && prey.flares > 0) { // flare decoys the missile
                        prey.flares--; parts(s, b.x, b.y, 16, { speed: 3, colors: ['#fff', '#ffb347', '#f66'], size: 3, life: 25 });
                        text(s, cx(prey), prey.y - 34, 'FLARE!', '#ffb347'); snd(s, 'hit', b.x); s.shells.splice(i, 1); continue;
                    }
                    b.vx += (mx / m * 4.2 - b.vx) * 0.04; b.vy += (my / m * 4.2 - b.vy) * 0.04;
                }
            }
            b.x += b.vx; b.y += b.vy; b.life--;
            let gone = b.life <= 0 || b.x < 0 || b.x > WORLD_WIDTH || b.y < -10;
            if (b.y >= GROUND_Y) { gone = true; parts(s, b.x, GROUND_Y, 3, { speed: 1, colors: ['#a86'], size: 2, life: 15, up: 1 }); }
            const box = { x: b.x - b.width / 2, y: b.y - b.height / 2, width: b.width, height: b.height };
            if (!gone) for (const c of choppers(s)) {
                if (b.kind === 'rpg' && c.flares > 0 && c.upgrades && perk(c, 'flares', 4) && hostile(s, c.team, b.team) && dist(cx(c) - b.x, cy(c) - b.y) < 60) {
                    c.flares--; parts(s, b.x, b.y, 14, { speed: 3, colors: ['#fff', '#ccc', '#9cf'], size: 2, life: 22 }); text(s, cx(c), c.y - 34, 'CHAFF!', '#9cf'); gone = true; break;
                }
                if (hostile(s, c.team, b.team) && overlap(c, box)) { damageChopper(s, c, b.tech ? techDamage(c, b.dmg) : b.dmg, owner); gone = true; break; }
            }
            if (!gone && b.kind !== 'aam') for (let j = s.units.length - 1; j >= 0; j--) {
                const u = s.units[j];
                if (hostile(s, u.team, b.team) && overlap(u, box)) {
                    damageUnit(s, j, b.dmg, owner ? { player: owner, direct: false } : null); gone = true;
                    if (b.src && !s.units.includes(u) && s.units.includes(b.src)) promote(s, b.src);
                    break;
                }
            }
            if (!gone && b.hut !== undefined) { const h = s.huts[b.hut]; if (h && h.garrison && hostile(s, h.garrison.team, b.team) && Math.abs(b.x - hutDoor(h)) < h.w / 2 + 4 && b.y > GROUND_Y - h.h - 8) { damageHut(s, h, b.dmg, owner); gone = true; } }
            if (!gone && b.kind !== 'heli' && b.kind !== 'aa' && b.kind !== 'rocket' && b.kind !== 'missile' && b.kind !== 'aam') { const eb = enemyBase(s, b.team); if (eb && overlap(eb, box)) { damageBase(s, eb, b.dmg, b.x, b.y, owner); gone = true; } }
            if (gone && b.splash && (b.kind === 'aam' || b.kind === 'agm') && b.life > 0) splashBlast(s, b, owner);
            if (gone) {
                if (b.kind === 'rpg') parts(s, b.x, Math.min(b.y, GROUND_Y), 10, { speed: 2, colors: ['#ff0', '#f80', '#555'], size: 3, life: 22 });
                if (b.kind === 'shell' && b.y < GROUND_Y + 1) parts(s, b.x, Math.min(b.y, GROUND_Y), 5, { speed: 1.5, colors: ['#ff0', '#f80'], size: 3, life: 15 });
                s.shells.splice(i, 1);
            }
        }
        // Bombs
        for (let i = s.bombs.length - 1; i >= 0; i--) {
            const b = s.bombs[i];
            b.vy += 0.28; b.x += b.vx; b.y += b.vy;
            let boom = b.y >= GROUND_Y - 4;
            const box = { x: b.x - 6, y: b.y - 6, width: 12, height: 12 };
            if (!boom && s.units.some(u => hostile(s, u.team, b.team) && overlap(u, box))) boom = true;
            if (!boom && !b.mortar && choppers(s).some(c => hostile(s, c.team, b.team) && overlap(c, box))) boom = true;
            if (boom) { s.bombs.splice(i, 1); explodeBomb(s, b, b.x, Math.min(b.y, GROUND_Y - 4)); }
        }
    }

    // ---------------------------------------------------------------------
    // Collisions & progression
    // ---------------------------------------------------------------------
    function checkCollisions(s) {
        s.players.forEach(p => {
            if (!p.alive) return;
            for (const u of s.units) {
                if (hostile(s, u.team, p.team) && u.type === 'tank' && overlap(p, u)) { damagePlayer(s, p, 30, 'COLLISION'); p.vy = -3; break; }
            }
            choppers(s).forEach(c => {
                if (c === p || !hostile(s, c.team, p.team) || c.id < p.id) return; // handle each pair once
                if (overlap(p, c)) {
                    damagePlayer(s, p, 50, 'COLLISION');
                    damageChopper(s, c, c.team === AI ? 60 : 50, null, 'COLLISION');
                    p.vx = -sign(c.x - p.x) * 4;
                    if (c.team !== AI) c.vx = sign(c.x - p.x) * 4;
                }
            });
        });
    }
    function checkWaveClear(s) {
        if (s.status !== 'playing' || (s.hostages.length === 0 && !commandPhase(s))) return;
        // Command phase: destroying the enemy base takes the sector; hostages aboard count as rescued
        const assault = commandPhase(s) && s.bases[1].destroyed;
        if (assault) s.players.forEach(p => { if (p.alive && p.carrying > 0) unloadHostages(s, p); });
        const rescuesDone = !commandPhase(s) && s.hostages.every(h => h.state === 'saved' || h.state === 'dead') && s.players.every(p => p.carrying === 0);
        if (assault || rescuesDone) {
            s.waveAssault = assault;
            // Each bunker the squad holds at the end of the wave pays out too
            s.waveBunkers = s.huts.filter(h => !h.ruined && h.level >= 1 && h.garrison && h.garrison.team !== AI).length;
            s.waveBonus = s.waveRescued * 50 * s.wave + (s.waveLost === 0 ? 500 : 0) + s.waveBunkers * BUNKER_BONUS;
            s.players.forEach(p => { p.score += s.waveBonus; if (s.waveLost === 0) p.stats.perfectWaves++; earn(s, p, Math.round((100 + (s.waveLost === 0 ? 100 : 0)) * threat(s))); });
            if (s.mode === 'solo' && s.wave % BOSS_EVERY === 0 && s.lives < SOLO_MAX_SPARES) { s.lives++; s.players.forEach(p => text(s, cx(p), p.y - 50, '+1 CHOPPER', '#8f8')); }
            if (s.mode === 'coop') { s.lives++; s.players.forEach(p => text(s, cx(p), p.y - 50, '+1 LIFE', '#8f8')); }
            s.status = 'waveclear'; s.statusTimer = 0;
            snd(s, 'dropoff');
        }
    }

    // ---------------------------------------------------------------------
    // Step
    // ---------------------------------------------------------------------
    const EMPTY = { l: 0, r: 0, u: 0, d: 0, f: 0, b: 0, bo: 0, buy: null };
    // Wave checkpoints (solo): a compact save taken at a wave clear, and a way to resume a fresh game from it.
    // The game picks up at the "wave clear" screen so the next wave sets up exactly as it normally would.
    const CHECKPOINT_VERSION = 1;
    function checkpoint(s) {
        const p = s.players[0], army = {};
        s.units.forEach(u => { if (u.team === p.team && !u.ai && UNITS[u.type]) army[u.type] = (army[u.type] || 0) + 1; });
        return { v: CHECKPOINT_VERSION, wave: s.wave, lives: s.lives, score: p.score, credits: p.credits, rescued: p.rescued, lost: p.lost, troops: p.troops,
            upgrades: Object.assign({}, p.upgrades), stats: Object.assign({}, p.stats), army };
    }
    function restoreCheckpoint(s, c) {
        if (!c || c.v !== CHECKPOINT_VERSION || s.mode !== 'solo' || !(c.wave >= 1)) return false;
        const p = s.players[0];
        s.wave = c.wave; s.lives = c.lives | 0;
        // Re-buy each upgrade level so derived stats (hull, speed, bombs, missiles, flares) come out right
        p.credits = 1e9;
        Object.keys(UPGRADES).forEach(k => { const n = Math.min((c.upgrades && c.upgrades[k]) | 0, UPGRADES[k].costs.length); for (let i = p.upgrades[k] || 0; i < n; i++) buyUpgrade(s, p, k); });
        Object.keys(c.army || {}).forEach(t => { if (has(UNITS, t)) for (let i = 0; i < Math.min(c.army[t] | 0, 60); i++) buyUnit(s, p, t); });
        p.score = c.score | 0; p.credits = c.credits | 0; p.rescued = c.rescued | 0; p.lost = c.lost | 0; p.troops = Math.min(c.troops | 0, MAX_TROOPS);
        if (c.stats) Object.keys(p.stats).forEach(k => { if (typeof c.stats[k] === 'number') p.stats[k] = c.stats[k]; });
        p.health = p.maxHealth; p.bombs = p.maxBombs; p.aam = aamMax(p);
        s.fx = []; s.status = 'waveclear'; s.statusTimer = 179; s.waveRescued = 0; s.waveLost = 0; s.waveBonus = 0; s.waveBunkers = 0; s.continued = true;
        return true;
    }
    function step(s, inputs) {
        s.fx = [];
        s.frame++;
        if (s.status === 'playing') {
            s.players.forEach((p, i) => updatePlayer(s, p, (inputs && inputs[i]) || EMPTY));
            updateHostages(s);
            updateUnits(s); medicTick(s); reservesTick(s);
            if (s.mode !== 'versus') updateAiHeli(s);
            updateStrikes(s);
            updateParas(s);
            updateProjectiles(s);
            updatePickups(s);
            checkCollisions(s);
            if (s.mode !== 'versus' && s.status === 'playing') checkWaveClear(s);
        } else if (s.status === 'dying') {
            s.statusTimer++;
            const p = s.players[0];
            updateDyingPlayer(s, p);
            if (p.respawn > 120) { s.status = 'over'; s.statusTimer = 0; s.endReason = 'CHOPPER DOWN'; }
        } else if (s.status === 'waveclear') {
            s.statusTimer++;
            if (s.statusTimer === 180) { setupWave(s, s.wave + 1); s.status = 'playing'; s.statusTimer = 0; }
        } else {
            s.statusTimer++;
        }
        return s;
    }

    // Cheap state fingerprint for desync detection between lockstep peers.
    function hash(s) {
        let h = 2166136261;
        const mix = v => { const n = Number.isFinite(v) ? Math.round(v * 1000) | 0 : 0x7fffffff; h ^= n; h = Math.imul(h, 16777619); };
        mix(s.frame); mix(s.rs);
        s.players.forEach(p => { mix(p.x); mix(p.y); mix(p.health); mix(p.credits); mix(p.score); mix(p.carrying); });
        s.bases.forEach(b => mix(b.health));
        s.units.forEach(u => { mix(u.x); mix(u.health); });
        mix(s.hostages.length); mix(s.bullets.length); mix(s.shells.length); mix(s.pickups.length); mix(s.lives); mix(s.strikes.length); mix(s.aiCredits); mix(s.balloons.length);
        s.players.forEach(p => { mix(p.rally === null ? -1 : p.rally); mix(p.strikeCooldown); mix(p.troops); mix(p.boost); });
        mix(s.paras.length);
        s.huts.forEach(h => { mix(h.garrison ? h.garrison.team * 10 + h.garrison.count : -5); mix(h.hp); mix(h.level); mix(h.ruined ? 1 : 0); mix(h.aaTimer); mix(h.troopTimer); });
        const STATUS = ['playing', 'dying', 'waveclear', 'over'], HSTATE = ['waiting', 'running', 'aboard', 'saved', 'dead'], TYPES = ['soldier', 'tank', 'aa'];
        mix(s.wave); mix(STATUS.indexOf(s.status)); mix(s.statusTimer); mix(s.waveRescued); mix(s.waveLost); mix(s.aiThink); mix(s.convoyTimer); mix(s.supplyTimer); s.huts.forEach(h => mix(h.mortarTimer || 0)); mix(s.hostageTimer);
        const a = s.ai; mix(a.x); mix(a.y); mix(a.health); mix(a.alive ? 1 : 0); mix(a.respawn); mix(a.boss ? 1 : 0); mix(a.mode); mix(a.modeTimer);
        s.players.forEach(p => { mix(Object.keys(p.stats).reduce((a, k) => a + p.stats[k], 0)); mix(p.alive ? 1 : 0); mix(p.bombs); mix(p.respawn); mix(p.vx); mix(p.vy); mix(p.combo); mix(p.upgrades.gun); mix(p.upgrades.armor); mix(p.upgrades.engine); mix(p.upgrades.bay); mix(p.upgrades.repair); mix(p.upgrades.missiles || 0); mix(p.upgrades.training || 0); mix(p.upgrades.winch || 0); mix(p.upgrades.plating || 0); mix(p.upgrades.warhead || 0); mix(p.upgrades.jammer || 0); mix(p.upgrades.rockets || 0); mix(p.upgrades.drones || 0); mix(p.upgrades.medics || 0); mix(p.upgrades.heavy || 0); mix(p.upgrades.logistics || 0); mix(p.upgrades.reserves || 0); mix(p.flares); mix(p.aam); mix(p.aamCooldown); mix(p.barrageCooldown || 0); mix(p.maxBombs); mix(p.speed); mix(p.lost); });
        s.hostages.forEach(o => { mix(o.x); mix(HSTATE.indexOf(o.state)); mix(o.carrier); mix(o.blocked); mix(o.bleed); mix(o.vip ? 1 : 0); });
        s.units.forEach(u => { mix(u.y); mix(u.team); mix(TYPES.indexOf(u.type)); });
        s.bombs.forEach(b => { mix(b.x); mix(b.y); });
        s.pickups.forEach(k => mix(k.x)); s.paras.forEach(k => { mix(k.x); mix(k.y); }); s.strikes.forEach(k => mix(k.x));
        return h >>> 0;
    }

    return { PROMOTE, checkpoint, restoreCheckpoint, aiQuota, unitCost, createGame, step, hash, threat, upgradeCost, UNITS, UPGRADES, TECH_TREE, ENEMY_TECH, PICKUPS, BOSS_EVERY, HUT_HP, AAM, BARRAGE, WOUND_FRAMES, AIRSTRIKE, AA, BOOST, COAX, HOSTAGE_ESCAPE, BASE_SAFE, BUY_CODES, aamMax, SUPPLY, CONVOY, MORTAR, FIELD_HOSPITAL, FORT, FORT_CODES, MAX_TROOPS, LOAD_RANGE, WORLD_WIDTH, GROUND_Y, MAX_CARRY, MAX_BOMBS, MAX_ALLIES, GARRISON_CAP, COMMAND_WAVE, TERRITORY, allyCap, commandPhase, AI, EMPTY };
});
