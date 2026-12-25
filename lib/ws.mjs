import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

/**
 * Minimal, standards-compliant RFC 6455 WebSocket server with zero dependencies.
 */
export class MiniWebSocketServer extends EventEmitter {
  constructor(httpServer) {
    super();
    this.clients = new Set();
    httpServer.on('upgrade', (req, socket, head) => {
      this._handleUpgrade(req, socket, head);
    });

    // Periodic heartbeat to detect dead Wi-Fi / mobile sleep connections
    this._pingTimer = setInterval(() => {
      for (const client of this.clients) {
        if (!client.isAlive) {
          client.terminate();
          continue;
        }
        client.isAlive = false;
        client.ping();
      }
    }, 10000);
    this._pingTimer.unref?.();
  }

  _handleUpgrade(req, socket, head) {
    const upgrade = (req.headers.upgrade || '').toLowerCase();
    const key = req.headers['sec-websocket-key'];
    if (upgrade !== 'websocket' || !key) {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }

    const accept = crypto
      .createHash('sha1')
      .update(key + GUID)
      .digest('base64');

    const headers = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${accept}`,
      '\r\n',
    ];
    socket.setNoDelay(true);
    socket.write(headers.join('\r\n'));

    const client = new MiniWebSocketClient(socket, req);
    this.clients.add(client);
    client.on('close', () => {
      this.clients.delete(client);
    });

    this.emit('connection', client, req);
    if (head && head.length > 0) {
      client._onData(head);
    }
  }

  close() {
    clearInterval(this._pingTimer);
    for (const client of this.clients) {
      client.close();
    }
  }
}

export class MiniWebSocketClient extends EventEmitter {
  constructor(socket, req) {
    super();
    this.socket = socket;
    this.req = req;
    this.readyState = 1; // OPEN
    this.isAlive = true;
    this._buffer = Buffer.alloc(0);
    this._fragments = [];
    this._fragmentOpcode = 0;

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('error', () => this._cleanup());
    socket.on('close', () => this._cleanup());
    socket.on('end', () => this._cleanup());
  }

  _onData(chunk) {
    this.isAlive = true;
    this._buffer = this._buffer.length === 0 ? chunk : Buffer.concat([this._buffer, chunk]);

    while (this._buffer.length >= 2) {
      const b0 = this._buffer[0];
      const b1 = this._buffer[1];
      const fin = (b0 & 0x80) !== 0;
      const opcode = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let payloadLen = b1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (this._buffer.length < 4) return;
        payloadLen = this._buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this._buffer.length < 10) return;
        const bigLen = this._buffer.readBigUInt64BE(2);
        if (bigLen > 1024n * 1024n) {
          this.terminate();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      if (payloadLen > 1024 * 1024) {
        this.terminate();
        return;
      }

      const maskLen = masked ? 4 : 0;
      if (this._buffer.length < offset + maskLen + payloadLen) return;

      let payload;
      if (masked) {
        const mask = this._buffer.subarray(offset, offset + 4);
        offset += 4;
        payload = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i++) {
          payload[i] = this._buffer[offset + i] ^ mask[i & 3];
        }
      } else {
        payload = Buffer.from(this._buffer.subarray(offset, offset + payloadLen));
      }

      this._buffer = this._buffer.subarray(offset + payloadLen);

      // Control frames
      if (opcode === 0x8) {
        // Close
        this._sendFrame(0x8, Buffer.alloc(0));
        this.terminate();
        return;
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        this._sendFrame(0xA, payload);
        continue;
      }
      if (opcode === 0xA) {
        // Pong
        this.isAlive = true;
        continue;
      }

      // Data frames (support fragmentation)
      if (opcode !== 0x0) {
        this._fragmentOpcode = opcode;
        this._fragments = [payload];
      } else {
        this._fragments.push(payload);
      }

      if (fin) {
        const full = this._fragments.length === 1
          ? this._fragments[0]
          : Buffer.concat(this._fragments);
        const op = this._fragmentOpcode;
        this._fragments = [];
        this._fragmentOpcode = 0;

        if (op === 0x1) {
          this.emit('message', full.toString('utf8'));
        } else if (op === 0x2) {
          this.emit('message', full);
        }
      }
    }
  }

  _sendFrame(opcode, data) {
    if (this.readyState !== 1 || this.socket.destroyed) return;
    const payload = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.allocUnsafe(2);
      header[0] = 0x80 | opcode;
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.allocUnsafe(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.allocUnsafe(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch {
      this._cleanup();
    }
  }

  send(text) {
    this._sendFrame(0x1, text);
  }

  ping() {
    this._sendFrame(0x9, Buffer.alloc(0));
  }

  close() {
    if (this.readyState !== 1) return;
    this._sendFrame(0x8, Buffer.alloc(0));
    this.readyState = 3;
    this.socket.end();
  }

  terminate() {
    this.readyState = 3;
    if (!this.socket.destroyed) {
      this.socket.destroy();
    }
    this._cleanup();
  }

  _cleanup() {
    if (this._closed) return;
    this._closed = true;
    this.readyState = 3;
    this.emit('close');
  }
}
