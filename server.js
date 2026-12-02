'use strict';
/* =====================================================================
   Online-Server: liefert das Spiel aus und verwaltet Räume per WebSocket.
   ---------------------------------------------------------------------
   • Räume mit 5-stelligem Code, Bedenkzeit mit Inkrement, Farbwahl
   • Der Server prüft jeden Zug mit derselben Regel-Engine wie der Browser
     (sie wird beim Start aus index.html gelesen – eine Quelle für beide)
   • Uhren laufen auf dem Server; Zeitüberschreitung, Aufgabe, Remis-Angebot,
     Revanche, Wiederverbinden nach Verbindungsabbruch (60 s Schonfrist)
   Start: npm install && npm start  (Port aus PORT, Standard 3000)
   ===================================================================== */
const http = require('http');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = +process.env.PORT || +process.argv[2] || 3000;
const GAME_FILE = path.join(__dirname, 'index.html');
const RECONNECT_GRACE = 60_000;          // so lange darf ein Spieler während der Partie weg sein
const ROOM_IDLE_MAX = 30 * 60_000;       // verwaiste Räume werden danach gelöscht
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // ohne 0/O und 1/I

/* ---------------- Regel-Engine aus der HTML laden ---------------- */
const html = fs.readFileSync(GAME_FILE);
const R = (() => {
  const src = html.toString('utf8').match(/<script id="engineCore">([\s\S]*?)<\/script>/);
  if (!src) throw new Error('engineCore-Block in index.html nicht gefunden');
  const ctx = { performance, console, Math, Map, Set, Int8Array, Int16Array, Int32Array, Uint8Array, Uint32Array,
    Float64Array, String, Number, Infinity, Object, Array, JSON };
  vm.createContext(ctx);
  vm.runInContext(src[1] + '\nthis.R = { initialState, resolveStatus, applyMove, checkRepetition };', ctx);
  return ctx.R;
})();

/* ---------------- Räume ---------------- */
const rooms = new Map();                 // code → Raum
const tokenRoom = new Map();             // Spieler-Token → code

function newCode() {
  for (;;) {
    let c = '';
    for (let i = 0; i < 5; i++) c += CODE_CHARS[crypto.randomInt(CODE_CHARS.length)];
    if (!rooms.has(c)) return c;
  }
}
const cleanName = n => String(n || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16) || 'Gast';
const validTc = tc => {
  if (!tc) return null;
  const base = Math.round(+tc.base), inc = Math.round(+tc.inc || 0);
  if (!(base >= 30_000 && base <= 3 * 3600_000 && inc >= 0 && inc <= 60_000)) return null;
  return { base, inc };
};

function startGame(room) {
  room.gameId++;
  room.states = [R.resolveStatus(R.initialState())];
  room.moves = [];
  room.status = 'playing';
  room.result = null;
  room.drawOffer = 0;
  room.rematch = [];
  room.clocks = room.tc ? { 1: room.tc.base, 2: room.tc.base } : null;
  room.running = 0;                      // Uhren starten nach dem ersten Zug von Hell
  room.since = Date.now();
  clearTimeout(room.flagTimer);
}

function seat(room, color) { return room.players.find(p => p.color === color); }

/** Restzeit einer Seite jetzt (die laufende Uhr wird abgezogen). */
function timeLeft(room, c) {
  if (!room.clocks) return null;
  return room.clocks[c] - (room.running === c ? Date.now() - room.since : 0);
}

function finish(room, winner, reason) {
  room.status = 'over';
  room.result = { winner, reason };
  if (room.clocks && room.running) room.clocks[room.running] = Math.max(0, timeLeft(room, room.running));
  room.running = 0;
  room.drawOffer = 0;
  clearTimeout(room.flagTimer);
}

function armFlag(room) {
  clearTimeout(room.flagTimer);
  if (!room.clocks || !room.running || room.status !== 'playing') return;
  room.flagTimer = setTimeout(() => {
    if (room.status !== 'playing' || !room.running) return;
    if (timeLeft(room, room.running) > 0) return armFlag(room);
    finish(room, 3 - room.running, 'zeit');
    broadcast(room);
  }, Math.max(0, timeLeft(room, room.running)) + 30);
}

function snapshot(room, pl) {
  const name = c => { const p = seat(room, c); return p ? p.name : null; };
  const online = c => { const p = seat(room, c); return !!(p && p.ws); };
  return {
    t: 'room', code: room.code, gameId: room.gameId, tc: room.tc, you: pl.color,
    names: { 1: name(1), 2: name(2) }, online: { 1: online(1), 2: online(2) },
    status: room.status, moves: room.moves, result: room.result,
    clocks: room.clocks ? { 1: timeLeft(room, 1), 2: timeLeft(room, 2) } : null,
    running: room.running, drawOffer: room.drawOffer, rematch: room.rematch,
  };
}

function send(ws, msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }
function broadcast(room) {
  room.touched = Date.now();
  for (const p of room.players) send(p.ws, snapshot(room, p));
}

function leaveRoom(client) {
  const code = tokenRoom.get(client.token);
  const room = code && rooms.get(code);
  tokenRoom.delete(client.token);
  if (!room) return;
  const pl = room.players.find(p => p.token === client.token);
  if (!pl) return;
  if (room.status === 'playing') finish(room, 3 - pl.color, 'aufgabe');
  room.players = room.players.filter(p => p !== pl);
  if (!room.players.length) { clearTimeout(room.flagTimer); rooms.delete(room.code); return; }
  if (room.status === 'waiting') { rooms.delete(room.code); return; }
  room.rematch = [];
  broadcast(room);
}

/* ---------------- Nachrichten ---------------- */
function onMessage(client, msg) {
  const code = tokenRoom.get(client.token);
  const room = code && rooms.get(code);
  const pl = room && room.players.find(p => p.token === client.token);

  switch (msg.t) {
    case 'hello': {                      // (Wieder-)Anmelden mit festem Token aus dem Browser
      if (typeof msg.token !== 'string' || msg.token.length < 16 || msg.token.length > 64) return;
      client.token = msg.token;
      const c = tokenRoom.get(client.token), r = c && rooms.get(c);
      const p = r && r.players.find(x => x.token === client.token);
      if (p) {
        if (p.ws && p.ws !== client.ws) p.ws.close(4000, 'neue Verbindung');
        p.ws = client.ws; p.goneAt = 0;
        broadcast(r);
      } else send(client.ws, { t: 'idle' });
      return;
    }
    case 'create': {
      if (!client.token) return;
      if (room && room.status === 'playing') return send(client.ws, { t: 'error', msg: 'Du spielst schon eine Partie.' });
      leaveRoom(client);
      const color = msg.color === 1 || msg.color === 2 ? msg.color : 1 + crypto.randomInt(2);
      const r = { code: newCode(), tc: validTc(msg.tc), players: [], gameId: 0, status: 'waiting', moves: [], result: null,
        clocks: null, running: 0, drawOffer: 0, rematch: [], touched: Date.now() };
      r.players.push({ token: client.token, ws: client.ws, name: cleanName(msg.name), color, goneAt: 0 });
      rooms.set(r.code, r);
      tokenRoom.set(client.token, r.code);
      broadcast(r);
      return;
    }
    case 'join': {
      if (!client.token) return;
      const c = String(msg.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      const r = rooms.get(c);
      if (!r) return send(client.ws, { t: 'error', msg: `Raum ${c || '?'} gibt es nicht (mehr).` });
      if (r === room) return broadcast(r);
      if (r.players.length >= 2) return send(client.ws, { t: 'error', msg: 'Der Raum ist schon voll.' });
      if (room && room.status === 'playing') return send(client.ws, { t: 'error', msg: 'Du spielst schon eine Partie.' });
      leaveRoom(client);
      r.players.push({ token: client.token, ws: client.ws, name: cleanName(msg.name), color: 3 - r.players[0].color, goneAt: 0 });
      tokenRoom.set(client.token, r.code);
      startGame(r);
      broadcast(r);
      return;
    }
    case 'leave': leaveRoom(client); send(client.ws, { t: 'idle' }); return;
  }

  if (!room || !pl) return send(client.ws, { t: 'idle' });

  switch (msg.t) {
    case 'move': {
      const st = room.states[room.states.length - 1];
      if (room.status !== 'playing' || st.turn !== pl.color || msg.n !== room.moves.length) return send(client.ws, snapshot(room, pl));
      const m = st.an.moves.find(x => x.from === msg.from && x.to === msg.to && x.k === msg.k);
      if (!m) return send(client.ws, snapshot(room, pl));
      if (room.clocks) {
        if (room.running === pl.color) {
          const left = timeLeft(room, pl.color);
          if (left <= 0) { finish(room, 3 - pl.color, 'zeit'); return broadcast(room); }
          room.clocks[pl.color] = left;
        }
        room.clocks[pl.color] += room.tc.inc;
      }
      const ns = R.checkRepetition(room.states, R.resolveStatus(R.applyMove(st, m, true)));
      room.states.push(ns);
      room.moves.push({ from: m.from, to: m.to, k: m.k });
      if (room.drawOffer && room.drawOffer !== pl.color) room.drawOffer = 0;   // Zug = Angebot abgelehnt
      if (ns.winner) finish(room, ns.winner, ns.reason);
      else if (ns.draw) finish(room, 0, ns.reason || 'patt');
      else { room.running = 3 - pl.color; room.since = Date.now(); armFlag(room); }
      broadcast(room);
      return;
    }
    case 'resign':
      if (room.status !== 'playing') return;
      finish(room, 3 - pl.color, 'aufgabe');
      broadcast(room);
      return;
    case 'draw':                         // anbieten oder (wenn der Gegner angeboten hat) annehmen
      if (room.status !== 'playing') return;
      if (room.drawOffer === 3 - pl.color) finish(room, 0, 'einigung');
      else room.drawOffer = pl.color;
      broadcast(room);
      return;
    case 'decline':
      if (room.drawOffer === 3 - pl.color) { room.drawOffer = 0; broadcast(room); }
      return;
    case 'rematch':
      if (room.status !== 'over' || room.players.length < 2) return;
      if (!room.rematch.includes(pl.color)) room.rematch.push(pl.color);
      if (room.rematch.length === 2) {
        for (const p of room.players) p.color = 3 - p.color;    // Farben tauschen
        startGame(room);
      }
      broadcast(room);
      return;
  }
}

function onClose(client) {
  const code = tokenRoom.get(client.token), room = code && rooms.get(code);
  const pl = room && room.players.find(p => p.ws === client.ws);
  if (!pl) return;
  pl.ws = null;
  pl.goneAt = Date.now();
  broadcast(room);
  if (room.status === 'playing') {
    setTimeout(() => {
      if (pl.ws || room.status !== 'playing' || !room.players.includes(pl)) return;
      finish(room, 3 - pl.color, 'verlassen');
      broadcast(room);
    }, RECONNECT_GRACE);
  }
}

// Aufräumen: Räume ohne verbundene Spieler nach einer Weile löschen
setInterval(() => {
  const now = Date.now();
  for (const [code, r] of rooms) {
    if (r.players.some(p => p.ws)) continue;
    if (now - r.touched > ROOM_IDLE_MAX) {
      clearTimeout(r.flagTimer);
      for (const p of r.players) tokenRoom.delete(p.token);
      rooms.delete(code);
    }
  }
}, 5 * 60_000).unref();

/* ---------------- HTTP + WebSocket ---------------- */
const server = http.createServer((req, res) => {
  const url = req.url.split('?')[0];
  if (url === '/' || url === '/index.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
    // bei jeder Anfrage frisch lesen: Änderungen an index.html sind ohne Neustart sichtbar
    return res.end(fs.readFileSync(GAME_FILE));
  }
  if (url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Nicht gefunden');
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
wss.on('connection', ws => {
  const client = { ws, token: null };
  ws.alive = true;
  ws.on('pong', () => { ws.alive = true; });
  ws.on('message', data => {
    let msg;
    try { msg = JSON.parse(data); } catch (e) { return; }
    if (!msg || typeof msg.t !== 'string') return;
    if (msg.t === 'ping') return send(ws, { t: 'pong' });
    try { onMessage(client, msg); } catch (e) { console.error('Fehler bei Nachricht', msg.t, e); }
  });
  ws.on('close', () => onClose(client));
});
// Tote Verbindungen erkennen (z. B. Handy im Standby)
setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 25_000).unref();

server.listen(PORT, () => console.log(`Server läuft auf http://localhost:${PORT}`));
