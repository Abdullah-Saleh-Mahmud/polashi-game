'use strict';

const Room = require('./Room');

// Excludes visually-confusable characters (0/O, 1/I/L) since codes get
// typed/read aloud by friends.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_LENGTH = 5;
const ROOM_TTL_MS = 6 * 60 * 60 * 1000; // clean up rooms idle 6+ hours

class RoomManager {
  constructor() {
    this.rooms = new Map(); // code -> Room
  }

  _generateCode() {
    let code;
    do {
      code = Array.from(
        { length: CODE_LENGTH },
        () => CODE_ALPHABET[Math.floor(Math.random() * CODE_ALPHABET.length)]
      ).join('');
    } while (this.rooms.has(code));
    return code;
  }

  createRoom(options = {}) {
    const code = this._generateCode();
    const room = new Room(code, options);
    this.rooms.set(code, room);
    return room;
  }

  getRoom(code) {
    if (!code) return null;
    return this.rooms.get(code.toUpperCase().trim()) || null;
  }

  removeRoom(code) {
    this.rooms.delete(code);
  }

  cleanupStaleRooms() {
    const now = Date.now();
    for (const [code, room] of this.rooms.entries()) {
      const idleTooLong = now - room.lastActivityAt > ROOM_TTL_MS;
      if (idleTooLong && room.isEmpty()) {
        this.rooms.delete(code);
      }
    }
  }
}

module.exports = RoomManager;
