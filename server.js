'use strict';

const path = require('path');
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const RoomManager = require('./src/RoomManager');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

const roomManager = new RoomManager();

app.use(express.static(path.join(__dirname, 'public')));
app.get('/health', (req, res) => res.json({ ok: true }));

function broadcastState(room) {
  room.players.forEach((player) => {
    if (player.connected && player.socketId) {
      io.to(player.socketId).emit('state', room.getStateFor(player.id));
    }
  });
}

function getRoomForSocket(socket) {
  const data = socket.data || {};
  if (!data.roomCode) return null;
  return roomManager.getRoom(data.roomCode);
}

io.on('connection', (socket) => {
  socket.on('create_room', ({ name } = {}) => {
    const room = roomManager.createRoom();
    room.on('change', () => broadcastState(room));
    const result = room.addPlayer(name);
    if (!result.ok) {
      roomManager.removeRoom(room.code);
      socket.emit('error_message', { message: result.error });
      return;
    }
    room.attachSocket(result.playerId, socket.id);
    socket.data = { roomCode: room.code, playerId: result.playerId };
    socket.join(room.code);
    socket.emit('joined', {
      code: room.code,
      playerId: result.playerId,
      sessionToken: result.sessionToken,
    });
    broadcastState(room);
  });

  socket.on('join_room', ({ code, name } = {}) => {
    const room = roomManager.getRoom(code);
    if (!room) {
      socket.emit('error_message', { message: 'No room found with that code.' });
      return;
    }
    const result = room.addPlayer(name);
    if (!result.ok) {
      socket.emit('error_message', { message: result.error });
      return;
    }
    room.attachSocket(result.playerId, socket.id);
    socket.data = { roomCode: room.code, playerId: result.playerId };
    socket.join(room.code);
    socket.emit('joined', {
      code: room.code,
      playerId: result.playerId,
      sessionToken: result.sessionToken,
    });
    broadcastState(room);
  });

  socket.on('rejoin', ({ code, playerId, sessionToken } = {}) => {
    const room = roomManager.getRoom(code);
    if (!room || !room.rejoin(playerId, sessionToken, socket.id)) {
      socket.emit('rejoin_failed', {});
      return;
    }
    socket.data = { roomCode: room.code, playerId };
    socket.join(room.code);
    socket.emit('joined', { code: room.code, playerId, sessionToken });
    broadcastState(room);
  });

  function handleAction(eventName, fn) {
    socket.on(eventName, (payload = {}) => {
      const room = getRoomForSocket(socket);
      if (!room) {
        socket.emit('error_message', { message: 'Room not found. Try rejoining.' });
        return;
      }
      const { playerId } = socket.data;
      const result = fn(room, playerId, payload);
      if (!result || !result.ok) {
        socket.emit('error_message', { message: (result && result.error) || 'Action failed.' });
        return;
      }
      broadcastState(room);
    });
  }

  handleAction('start_game', (room, playerId) => room.startGame(playerId));
  handleAction('acknowledge_role', (room, playerId) => room.acknowledgeRole(playerId));
  handleAction('propose_team', (room, playerId, { teamIds }) => room.proposeTeam(playerId, teamIds || []));
  handleAction('submit_vote', (room, playerId, { vote }) => room.submitVote(playerId, vote));
  handleAction('submit_banner', (room, playerId, { color }) => room.submitBanner(playerId, color));
  handleAction('submit_assassin_pick', (room, playerId, { targetId }) =>
    room.submitAssassinPick(playerId, targetId)
  );
  handleAction('play_again', (room, playerId) => room.resetToLobby(playerId));

  // Not routed through handleAction: the removed player is gone from
  // room.players by the time we'd broadcast, so they need a direct,
  // separate notification rather than relying on the next state push.
  socket.on('remove_player', ({ targetId } = {}) => {
    const room = getRoomForSocket(socket);
    if (!room) {
      socket.emit('error_message', { message: 'Room not found. Try rejoining.' });
      return;
    }
    const { playerId } = socket.data;
    const result = room.removePlayer(playerId, targetId);
    if (!result.ok) {
      socket.emit('error_message', { message: result.error });
      return;
    }
    if (result.removedSocketId) {
      io.to(result.removedSocketId).emit('kicked', { message: 'The host removed you from the room.' });
    }
    broadcastState(room);
  });

  socket.on('disconnect', () => {
    const room = getRoomForSocket(socket);
    if (!room) return;
    room.handleDisconnect(socket.id);
    broadcastState(room);
  });
});

// Periodic cleanup of long-abandoned rooms.
setInterval(() => roomManager.cleanupStaleRooms(), 30 * 60 * 1000);

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`পলাশী (Polashi) server running: http://localhost:${PORT}`);
});
