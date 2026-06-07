// ═══════════════════════════════════════════════
//   DANZAD MALDITOS — BROADCAST MODULE
//   Rutas Firebase sincronizadas con panel_de_control.js
// ═══════════════════════════════════════════════

import { initializeApp }             from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getDatabase, ref, onValue } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-database.js";

// ── Firebase Config ──────────────────────────────────────
const firebaseConfig = {
  apiKey:            "AIzaSyCxd2sdNJZaQ0Rq_mF6Sn1wLQra4Eabp1U",
  authDomain:        "danzad-maldit0s.firebaseapp.com",
  databaseURL:       "https://danzad-maldit0s-default-rtdb.firebaseio.com",
  projectId:         "danzad-maldit0s",
  storageBucket:     "danzad-maldit0s.firebasestorage.app",
  messagingSenderId: "774607843671",
  appId:             "1:774607843671:web:ec64876ba81b6b50acce12"
};

const app = initializeApp(firebaseConfig);
const db  = getDatabase(app);

// ── Firebase Paths — sincronizadas con panel_de_control.js ──
//
//  /state              → flags globales del panel
//    .votingOpen       → boolean (voting activo)
//    .votingEnded      → boolean (votación terminada)
//    .waitingRoom      → boolean
//    .currentRound     → number
//    .timerEnd         → timestamp ms
//    .totalVotes       → number
//
//  /participants       → datos de los 10 participantes
//    /participant_N    → { name, image, number }
//
//  /votaciones         → votos individuales (escribe Vote)
//
//  /results            → resultados consolidados
//    /pairs            → parejas: pair_1..pair_5 { participants:[n,n], eliminated, votes }
//    /winner           → key de pareja ganadora (ej: "pair_2")

const PATH = {
  state:        "state",
  votingOpen:   "state/votingOpen",
  votingEnded:  "state/votingEnded",
  waitingRoom:  "state/waitingRoom",
  currentRound: "state/currentRound",
  timerEnd:     "state/timerEnd",
  totalVotes:   "state/totalVotes",
  participants: "participants",
  votaciones:   "votaciones",
  results:      "results",
  pairs:        "results/pairs",
  winner:       "results/winner",
};

// ── Estados ──────────────────────────────────────────────
const STATE = {
  WAITING:       "waiting",
  VOTING:        "voting",
  CONSOLIDATION: "consolidation",
  PAIRS:         "pairs",
  WINNER:        "winner"
};

// ── App State ────────────────────────────────────────────
let currentState        = null;
let participants        = {};       // { participant_1: {name, image, number}, ... }
let pairs               = {};       // { pair_1: {participants:[n,n], eliminated, votes}, ... }
let winner              = null;     // key string ej: "pair_2"

let votingOpen          = false;
let votingEnded         = false;
let timerEnd            = 0;
let currentRound        = 1;

let pairRevealInProgress = false;
let knownElimParticipants = new Set();
let knownElimPairs        = new Set();

// ── DOM ──────────────────────────────────────────────────
const screens = {
  waiting:       document.getElementById("screen-waiting"),
  voting:        document.getElementById("screen-voting"),
  consolidation: document.getElementById("screen-consolidation"),
  pairs:         document.getElementById("screen-pairs"),
  winner:        document.getElementById("screen-winner")
};

const overlayElim   = document.getElementById("overlay-elimination");
const connDot       = document.getElementById("conn-dot");
const connLabel     = document.getElementById("conn-label");

// Voting
const timerValueEl    = document.getElementById("timer-value");
const timerProgressEl = document.getElementById("timer-progress");
const TIMER_CIRCUM    = 2 * Math.PI * 54; // r=54
const votingRoundEl   = document.getElementById("voting-round-num");
const votingChipsEl   = document.getElementById("voting-chips");

// Waiting
const waitingGridEl   = document.getElementById("waiting-grid");

// Pairs
const pairsGridEl     = document.getElementById("pairs-grid");

// Consolidation pair reveal
const pairRevealEl    = document.getElementById("pair-reveal");

// Winner
const winnerCardsEl   = document.getElementById("winner-cards");
const winnerParticles = document.getElementById("winner-particles");

// Timer local
let timerInterval = null;

// ═══════════════════════════════════════════════
//   STATE MANAGER
// ═══════════════════════════════════════════════

function transitionTo(newState) {
  if (currentState === newState) return;
  console.log(`[Broadcast] ${currentState || "boot"} → ${newState}`);

  Object.values(screens).forEach(s => s.classList.remove("active"));
  currentState = newState;

  if (screens[newState]) screens[newState].classList.add("active");

  switch (newState) {
    case STATE.WAITING:       initWaiting();       break;
    case STATE.VOTING:        initVoting();        break;
    case STATE.CONSOLIDATION: initConsolidation(); break;
    case STATE.PAIRS:         initPairs();         break;
    case STATE.WINNER:        initWinner();        break;
  }
}

// ── Evaluar estado según flags Firebase ──────────────────
function evaluateState() {
  // Ganador tiene prioridad absoluta
  if (winner !== null) {
    transitionTo(STATE.WINNER);
    return;
  }

  // Votación activa
  if (votingOpen && !votingEnded) {
    transitionTo(STATE.VOTING);
    return;
  }

  // Votación terminada → mostrar resultados
  if (votingEnded && !votingOpen) {
    // Solo ir a consolidation si no estamos ya en pairs/winner
    if (currentState !== STATE.CONSOLIDATION && currentState !== STATE.PAIRS) {
      transitionTo(STATE.CONSOLIDATION);
    }
    return;
  }

  // Sala de espera o estado neutro
  transitionTo(STATE.WAITING);
}

// ═══════════════════════════════════════════════
//   LISTENERS FIREBASE (uno por ruta, nunca duplicados)
// ═══════════════════════════════════════════════

function listenParticipants() {
  onValue(ref(db, PATH.participants), snap => {
    participants = snap.val() || {};
    console.log("[Broadcast] /participants →", Object.keys(participants).length);
    // Refresh el estado actual si necesita participantes
    if (currentState === STATE.WAITING)  renderWaitingGrid();
    if (currentState === STATE.VOTING)   renderVotingChips();
    if (currentState === STATE.PAIRS)    renderPairsGrid();
  });
}

function listenSystem() {
  // Escuchar /state completo para tener todos los flags sincronizados
  onValue(ref(db, PATH.state), snap => {
    const s = snap.val() || {};
    console.log("[Broadcast] /state →", JSON.stringify(s));

    votingOpen    = !!s.votingOpen;
    votingEnded   = !!s.votingEnded;
    timerEnd      = s.timerEnd || 0;
    currentRound  = parseInt(s.currentRound || 1, 10);

    // Actualizar número de ronda en UI voting
    if (votingRoundEl) votingRoundEl.textContent = currentRound;

    // Gestionar timer local
    if (votingOpen && timerEnd) {
      startLocalTimer();
    } else {
      stopLocalTimer();
      if (timerValueEl) timerValueEl.textContent = "00:00";
    }

    evaluateState();
  });
}

function listenResults() {
  onValue(ref(db, PATH.pairs), snap => {
    pairs = snap.val() || {};
    console.log("[Broadcast] /results/pairs →", Object.keys(pairs).length);
    if (currentState === STATE.PAIRS) renderPairsGrid();
  });
}

function listenEliminations() {
  // Detectar participantes eliminados: pair con participants que tienen null
  // El panel los elimina seteando participants[slot] = null con eliminated=false en pair
  // También marca pair.eliminated = true para parejas eliminadas

  onValue(ref(db, PATH.pairs), snap => {
    const data = snap.val() || {};
    Object.entries(data).forEach(([key, pair]) => {
      // Pareja eliminada
      if (pair?.eliminated && !knownElimPairs.has(key)) {
        knownElimPairs.add(key);
        showEliminationPair(key, pair);
      }
    });
  });
}

function listenWinner() {
  onValue(ref(db, PATH.winner), snap => {
    const val = snap.val();
    if (val && val !== winner) {
      winner = val;
      console.log("[Broadcast] /results/winner →", winner);
      evaluateState();
      renderWinner();
    } else if (!val) {
      winner = null;
    }
  });
}

// ═══════════════════════════════════════════════
//   TIMER LOCAL (calculado desde timerEnd timestamp)
// ═══════════════════════════════════════════════

function startLocalTimer() {
  stopLocalTimer();
  tickTimer();
  timerInterval = setInterval(tickTimer, 500);
}

function stopLocalTimer() {
  if (timerInterval) { clearInterval(timerInterval); timerInterval = null; }
}

function tickTimer() {
  if (!timerEnd) return;
  const rem = Math.max(0, Math.round((timerEnd - Date.now()) / 1000));
  updateTimerUI(rem);
}

function updateTimerUI(seconds) {
  if (!timerValueEl) return;
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  timerValueEl.textContent = `${String(mins).padStart(2,"0")}:${String(secs).padStart(2,"0")}`;
  timerValueEl.classList.toggle("urgent", seconds <= 10);

  // Calcular duración total estimada para el ring (diferencia entre timerEnd y startedAt no disponible,
  // usamos 5 minutos como referencia o el máximo observado)
  if (timerProgressEl) {
    const totalSecs = 300; // fallback 5min — el ring es visual
    const ratio  = Math.min(1, seconds / totalSecs);
    const offset = TIMER_CIRCUM * (1 - ratio);
    timerProgressEl.style.strokeDasharray  = TIMER_CIRCUM;
    timerProgressEl.style.strokeDashoffset = offset;
  }
}

// ═══════════════════════════════════════════════
//   HELPERS: Participantes
// ═══════════════════════════════════════════════

/**
 * Devuelve lista de participantes ordenada numéricamente por .number
 * Evita el problema de ordenación lexicográfica (1,10,2,3...)
 */
function getSortedParticipants() {
  return Object.values(participants).sort((a, b) => {
    const na = parseInt(a.number, 10) || 0;
    const nb = parseInt(b.number, 10) || 0;
    return na - nb;
  });
}

/**
 * Busca participante por número (campo .number en Firebase)
 */
function getParticipantByNumber(num) {
  if (num == null) return null;
  const n = parseInt(num, 10);
  return Object.values(participants).find(p => parseInt(p.number, 10) === n) || null;
}

/**
 * Busca participante por key de Firebase (ej: "participant_3")
 */
function getParticipantByKey(key) {
  return participants[key] || null;
}

function imgTag(p, cls = "") {
  const src = p?.image || "";
  const alt = p?.name  || "";
  const fallback = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1 1'/%3E`;
  return `<img src="${src || fallback}" alt="${alt}" class="${cls}" onerror="this.src='${fallback}'">`;
}

// ═══════════════════════════════════════════════
//   STATE: WAITING
// ═══════════════════════════════════════════════

function initWaiting() {
  renderWaitingGrid();
}

function renderWaitingGrid() {
  if (!waitingGridEl) return;
  waitingGridEl.innerHTML = "";

  const list = getSortedParticipants(); // 1, 2, 3 ... 10 en orden correcto
  const durs   = [5,6,7,5.5,6.5,7.5,6,5.5,7,6.5];
  const delays = [0,0.5,1,1.5,0.8,0.3,1.2,0.7,0.2,1];
  const rots   = [-1,0.5,-0.5,1,-1.5,0.8,-0.3,1.2,-0.8,0.4];

  list.forEach((p, i) => {
    const card = document.createElement("div");
    card.className = "waiting-card";
    card.style.setProperty("--dur",   `${durs[i % durs.length]}s`);
    card.style.setProperty("--delay", `${delays[i % delays.length]}s`);
    card.style.setProperty("--rot",   `${rots[i % rots.length]}deg`);

    const num = p.number != null ? String(p.number).padStart(2,"0") : "";
    card.innerHTML = `
      ${imgTag(p)}
      <div class="waiting-card-number">${num}</div>
      <div class="waiting-card-name">${p.name || "—"}</div>
    `;
    waitingGridEl.appendChild(card);
  });
}

// ═══════════════════════════════════════════════
//   STATE: VOTING
// ═══════════════════════════════════════════════

function initVoting() {
  renderVotingChips();
}

function renderVotingChips() {
  if (!votingChipsEl) return;
  votingChipsEl.innerHTML = "";

  getSortedParticipants().forEach(p => {
    const chip = document.createElement("div");
    chip.className = "voting-chip";
    chip.innerHTML = `
      ${imgTag(p)}
      <span class="voting-chip-num">${p.number != null ? String(p.number).padStart(2,"0") : ""}</span>
      <span>${p.name || "—"}</span>
    `;
    votingChipsEl.appendChild(chip);
  });
}

// ═══════════════════════════════════════════════
//   STATE: CONSOLIDATION → secuencia de presentación
// ═══════════════════════════════════════════════

function initConsolidation() {
  pairRevealInProgress = false;
  // Mostrar título 3s, luego presentar parejas una a una
  setTimeout(runPairRevealSequence, 3000);
}

async function runPairRevealSequence() {
  if (pairRevealInProgress) return;
  pairRevealInProgress = true;

  // Ordenar pair_1..pair_5
  const pairList = Object.entries(pairs)
    .filter(([,p]) => p && !p.eliminated)
    .sort(([a],[b]) => {
      const na = parseInt(a.replace("pair_",""),10);
      const nb = parseInt(b.replace("pair_",""),10);
      return na - nb;
    });

  if (pairList.length === 0) {
    pairRevealInProgress = false;
    transitionTo(STATE.PAIRS);
    return;
  }

  for (let i = 0; i < pairList.length; i++) {
    const [, pair] = pairList[i];
    await revealOnePair(pair, i + 1);
    await sleep(600);
  }

  pairRevealInProgress = false;
  transitionTo(STATE.PAIRS);
}

function revealOnePair(pair, number) {
  return new Promise(resolve => {
    if (!pairRevealEl) { resolve(); return; }

    // Los participantes se guardan como números en pair.participants: [3, 7]
    const pts = pair.participants || [null, null];
    const pA  = getParticipantByNumber(pts[0]);
    const pB  = getParticipantByNumber(pts[1]);

    pairRevealEl.innerHTML = `
      <div class="pair-reveal-number">Pareja ${String(number).padStart(2,"0")}</div>
      <div class="pair-reveal-cards">
        <div class="pair-reveal-card">
          ${imgTag(pA)}
          <div class="pair-reveal-card-name">${pA?.name || "—"}</div>
        </div>
        <div class="pair-reveal-connector">×</div>
        <div class="pair-reveal-card">
          ${imgTag(pB)}
          <div class="pair-reveal-card-name">${pB?.name || "—"}</div>
        </div>
      </div>
    `;

    pairRevealEl.style.display = "flex";
    pairRevealEl.classList.remove("hiding");
    pairRevealEl.classList.add("showing");

    setTimeout(() => {
      pairRevealEl.classList.remove("showing");
      pairRevealEl.classList.add("hiding");
      setTimeout(() => {
        pairRevealEl.style.display = "none";
        pairRevealEl.classList.remove("hiding");
        resolve();
      }, 600);
    }, 3500);
  });
}

// ═══════════════════════════════════════════════
//   STATE: PAIRS
// ═══════════════════════════════════════════════

function initPairs() {
  renderPairsGrid();
}

function renderPairsGrid() {
  if (!pairsGridEl) return;
  pairsGridEl.innerHTML = "";

  const pairList = Object.entries(pairs).sort(([a],[b]) => {
    return parseInt(a.replace("pair_",""),10) - parseInt(b.replace("pair_",""),10);
  });

  if (pairList.length === 0) {
    pairsGridEl.innerHTML = `
      <p style="color:var(--c-grey);font-family:var(--font-mono);font-size:0.75rem;
                letter-spacing:0.3em;grid-column:1/-1;text-align:center;padding:3rem">
        CARGANDO PAREJAS...
      </p>`;
    return;
  }

  pairList.forEach(([key, pair], i) => {
    const pts = pair.participants || [null, null];
    const pA  = getParticipantByNumber(pts[0]);
    const pB  = getParticipantByNumber(pts[1]);
    const isElim = !!pair.eliminated;

    const card = document.createElement("div");
    card.className = "pair-card" + (isElim ? " eliminated" : "");
    card.dataset.pairKey = key;
    card.style.setProperty("--delay", `${i * 0.1}s`);

    const num = parseInt(key.replace("pair_",""),10);

    card.innerHTML = `
      <div class="pair-card-number">Pareja ${String(num).padStart(2,"0")}</div>
      <div class="pair-card-photos">
        ${imgTag(pA)}
        ${imgTag(pB)}
      </div>
      <div class="pair-card-names">
        <div class="pair-card-name">${pA?.name || "—"}</div>
        <div class="pair-card-name">${pB?.name || "—"}</div>
      </div>
    `;

    pairsGridEl.appendChild(card);
  });
}

// ═══════════════════════════════════════════════
//   ELIMINATION OVERLAY
// ═══════════════════════════════════════════════

function showEliminationPair(key, pair) {
  if (!overlayElim) return;

  const pts = pair.participants || [null, null];
  const pA  = getParticipantByNumber(pts[0]);
  const pB  = getParticipantByNumber(pts[1]);
  const num = parseInt(key.replace("pair_",""),10);

  overlayElim.innerHTML = `
    <div class="elim-flash"></div>
    <div class="elim-label">Pareja Eliminada</div>
    <div class="elim-photos">
      <div class="elim-photo">${imgTag(pA)}</div>
      <div class="elim-photo">${imgTag(pB)}</div>
    </div>
    <div class="elim-name">${pA?.name || "—"} · ${pB?.name || "—"}</div>
    <div class="elim-pair-label">Pareja ${String(num).padStart(2,"0")}</div>
  `;

  overlayElim.style.display = "flex";
  overlayElim.classList.remove("hide");
  overlayElim.classList.add("show");

  setTimeout(() => {
    overlayElim.classList.remove("show");
    overlayElim.classList.add("hide");
    setTimeout(() => {
      overlayElim.style.display = "none";
      overlayElim.classList.remove("hide");
    }, 500);
  }, 5000);
}

// ═══════════════════════════════════════════════
//   STATE: WINNER
// ═══════════════════════════════════════════════

function initWinner() {
  spawnParticles();
}

function renderWinner() {
  if (!winnerCardsEl || !winner) return;

  // winner es un key de pareja ej: "pair_2"
  const pair = pairs[winner] || {};
  const pts  = pair.participants || [null, null];
  const pA   = getParticipantByNumber(pts[0]);
  const pB   = getParticipantByNumber(pts[1]);

  winnerCardsEl.innerHTML = `
    <div class="winner-card">
      <div class="winner-card-photo-wrap">
        ${imgTag(pA, "winner-photo")}
      </div>
      <div class="winner-card-name">${pA?.name || "—"}</div>
    </div>
    <div class="winner-connector">&amp;</div>
    <div class="winner-card">
      <div class="winner-card-photo-wrap">
        ${imgTag(pB, "winner-photo")}
      </div>
      <div class="winner-card-name">${pB?.name || "—"}</div>
    </div>
  `;
}

let particleTimer = null;
function spawnParticles() {
  if (!winnerParticles) return;
  if (particleTimer) clearTimeout(particleTimer);
  winnerParticles.innerHTML = "";

  const cx = window.innerWidth  / 2;
  const cy = window.innerHeight / 2;

  for (let i = 0; i < 80; i++) {
    const angle = Math.random() * 2 * Math.PI;
    const dist  = 80 + Math.random() * 400;
    const size  = 1 + Math.random() * 3;
    const dur   = 1.2 + Math.random() * 1.8;
    const delay = Math.random() * 1.5;

    const p = document.createElement("div");
    p.className = "particle";
    p.style.cssText = `
      left:${cx}px;top:${cy}px;
      width:${size}px;height:${size}px;
      --tx:${Math.cos(angle)*dist}px;
      --ty:${Math.sin(angle)*dist}px;
      animation-duration:${dur}s;
      animation-delay:${delay}s;
      background:${Math.random()>0.5?"var(--c-gold)":"#fff"};
    `;
    winnerParticles.appendChild(p);
  }

  particleTimer = setTimeout(spawnParticles, 4000);
}

// ═══════════════════════════════════════════════
//   CONNECTION STATUS
// ═══════════════════════════════════════════════

function setConnected(ok) {
  if (!connDot || !connLabel) return;
  connDot.className = "connection-dot " + (ok ? "connected" : "error");
  connLabel.textContent = ok ? "EN VIVO" : "RECONECTANDO";
}

onValue(ref(db, ".info/connected"), snap => setConnected(!!snap.val()));

// ═══════════════════════════════════════════════
//   UTILIDADES
// ═══════════════════════════════════════════════

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ═══════════════════════════════════════════════
//   BOOT
// ═══════════════════════════════════════════════

function boot() {
  console.log("[Broadcast] Iniciando Danzad Malditos…");
  // Registrar todos los listeners una sola vez
  listenParticipants();
  listenSystem();      // evalúa estado automáticamente al recibir /state
  listenResults();
  listenEliminations();
  listenWinner();
  // Estado inicial mientras Firebase responde
  transitionTo(STATE.WAITING);
}

boot();
