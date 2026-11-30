import { createConnection } from 'node:net';
import { itemOverride, pcoFresh, serviceOnStage } from './model.mjs';
import { proPresenterAddress } from './propresenter.mjs';

const PORT = 3811;
const CHANNELS = new Set(['vtr2', 'vtr3', 'vtr4', 'vtr_p1', 'vtr_p2', 'vtr_p3']);
const FRAME_RATES = new Set([24, 25, 30, 50, 60]);
const hex = /^[0-9a-f]+$/i;
const fail = (status, message) => Object.assign(new Error(message), { status });

export function t2Settings(host, channel, frameRate) {
  return proPresenterAddress(host, PORT) && CHANNELS.has(channel) && FRAME_RATES.has(frameRate)
    ? { host, channel, frameRate } : null;
}

const lengthField = value => String(value.length).padStart(4, '0');
const hexLength = value => value.toString(16).padStart(4, '0');

function frameReader(socket) {
  let buffer = '';
  let pending;
  const stop = error => {
    const request = pending;
    pending = undefined;
    request?.reject(error);
    socket.destroy();
  };
  socket.on('error', stop);
  socket.on('close', () => stop(new Error('AMP socket closed')));
  socket.on('data', chunk => {
    buffer += chunk.toString('ascii');
    if (buffer.length > 4096) return stop(new Error('Oversized AMP response'));
    if (!pending) { buffer = ''; return; }
    buffer = buffer.replace(/^\s+/, '');
    let size = pending.size(buffer);
    if (size === -1 && buffer.length >= 2 && hex.test(buffer.slice(0, 2))) {
      // A trailing checksum can land in a separate TCP chunk after the next write.
      const withoutChecksum = buffer.slice(2).trimStart();
      size = pending.size(withoutChecksum);
      if (size !== -1) buffer = withoutChecksum;
    }
    if (size === -1) return stop(new Error('Unexpected AMP response'));
    if (!size || buffer.length < size) return;
    const { resolve } = pending;
    pending = undefined;
    const frame = buffer.slice(0, size);
    // The session uses a single outstanding request. Some servers suffix replies with CRLF or a checksum.
    buffer = '';
    resolve(frame);
  });
  return (message, size) => new Promise((resolve, reject) => {
    if (socket.destroyed) return reject(new Error('AMP socket unavailable'));
    pending = { size, resolve, reject };
    socket.write(message);
  });
}

async function amp(config, signal, connect, operation) {
  const socket = connect({ host: config.host, port: PORT, signal });
  socket.setNoDelay(true);
  const read = frameReader(socket);
  const open = '2' + String(config.channel.length).padStart(2, '0') + config.channel;
  try {
    if (await read('CRAT' + lengthField(open) + open + '\n', data => data.length >= 4 ? 4 : 0) !== '1001') {
      throw new Error('AMP channel rejected');
    }
    return await operation(async (command, group, code) => {
      const size = data => {
        if (data.length < 4) return 0;
        if (!hex.test(data.slice(0, 4)) || !group.includes(data[0].toLowerCase()) || data.slice(2, 4).toLowerCase() !== code) return -1;
        const count = parseInt(data[1], 16);
        if (count !== 10) return 4 + 2 * count;
        if (data.length < 8) return 0;
        return hex.test(data.slice(4, 8)) ? 8 + 2 * parseInt(data.slice(4, 8), 16) : -1;
      };
      const reply = await read('CMDS' + lengthField(command) + command + '\n', size);
      if (!hex.test(reply)) throw new Error('Invalid AMP payload');
      return Buffer.from(reply.slice(reply[1].toLowerCase() === 'a' ? 8 : 4), 'hex');
    });
  } finally {
    socket.destroy();
  }
}

function clipId(bytes) {
  if (!bytes.length) return null;
  const length = bytes.length >= 2 ? bytes.readUInt16BE(0) : 0;
  const name = length === bytes.length - 2 ? bytes.subarray(2) : bytes;
  if (name.length > 160) throw new Error('Invalid AMP clip ID');
  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(name).replace(/\0+$/, '').trimEnd();
  if (!decoded || /[\x00-\x1f\x7f]/.test(decoded)) throw new Error('Invalid AMP clip ID');
  return decoded;
}

function timecode(payload, frameRate) {
  if (payload.length !== 4) throw new Error('Invalid AMP timecode');
  const bcd = value => {
    const tens = value >> 4;
    const ones = value & 15;
    if (tens > 9 || ones > 9) throw new Error('Invalid AMP timecode digit');
    return tens * 10 + ones;
  };
  const frames = bcd(payload[0] & (frameRate <= 30 ? 0x3f : 0x7f));
  const seconds = bcd(payload[1] & 0x7f);
  const minutes = bcd(payload[2] & 0x7f);
  const hours = bcd(payload[3] & 0x3f);
  if (frames >= frameRate || seconds >= 60 || minutes >= 60 || hours >= 24) throw new Error('Invalid AMP timecode range');
  return hours * 3600 + minutes * 60 + seconds + frames / frameRate;
}

const loaded = async request => clipId(await request('a016', '8b', '16'));
const transport = async request => {
  const reply = await request('612002', '7', '20');
  if (reply.length !== 2) throw new Error('Invalid AMP status');
  return { playing: Boolean(reply[1] & 0x01), normal: !(reply[1] & 0x0e) };
};

async function sample(config, signal, connect, expected, now) {
  return amp(config, signal, connect, async request => {
    const name = await loaded(request);
    if (!name) return null;
    if (expected && name !== expected) return { mismatch: true };
    const before = await transport(request);
    const position = timecode(await request('610c04', '7', '00'), config.frameRate);
    const observedAt = new Date(now()).toISOString();
    const id = Buffer.from(name, 'utf8');
    const encoded = hexLength(id.length + 2) + hexLength(id.length) + id.toString('hex');
    const duration = timecode(await request('a217' + encoded, '8b', '17'), config.frameRate);
    const start = timecode(await request('a225' + encoded, '8b', '25'), config.frameRate);
    const after = await transport(request);
    if (await loaded(request) !== name || !before.normal || !after.normal || before.playing !== after.playing ||
        duration <= 0 || position < start || position - start > duration + 1) return null;
    return { name, observedAt, remaining: Math.max(0, duration - (position - start)), playing: after.playing };
  });
}

export class GrassValleyT2 {
  constructor(store, { publish, connect = createConnection, now = Date.now } = {}) {
    this.store = store;
    this.publish = publish;
    this.connect = connect;
    this.now = now;
    this.stopped = new AbortController();
    this.timer = setInterval(() => { void this.poll(); }, 1000);
    this.timer.unref();
  }

  settings() {
    const { host, channel, frameRate } = this.store.state.grassValleyT2 ?? {};
    return t2Settings(host, channel, frameRate);
  }

  context() {
    const config = this.settings();
    const service = serviceOnStage(this.store.state);
    if (!config || !service?.currentItemId || !service.liveStart) return null;
    if (service.source === 'pco' && !service.localControl && !pcoFresh(service, this.now())) return null;
    const { video, source, mediaId } = itemOverride(this.store.state, service.currentItemId);
    if (!video || source !== 't2' || typeof mediaId !== 'string' || !mediaId.startsWith('t2:')) return null;
    return { config, itemId: service.currentItemId, mediaId,
      key: JSON.stringify([config, service.id, service.timeId, service.currentItemId, service.liveStart, Boolean(service.localControl), mediaId]) };
  }

  signal() {
    return AbortSignal.any([this.stopped.signal, AbortSignal.timeout(1800)]);
  }

  async test() {
    const config = this.settings();
    if (!config) throw fail(400, 'Save the Grass Valley T2 connection first.');
    try {
      await amp(config, this.signal(), this.connect, transport);
    } catch {
      throw fail(502, 'Could not read the T2 player. Check its network address, AMP channel, and Remote mode.');
    }
  }

  async capture(config) {
    if (!config) throw fail(400, 'Save the Grass Valley T2 connection first.');
    let frame;
    try {
      frame = await sample(config, this.signal(), this.connect, null, this.now);
    } catch {
      throw fail(502, 'Could not read clip timing from the T2. Check its AMP settings and load a single clip.');
    }
    if (!frame) throw fail(409, 'Load a single clip on the configured T2 player and try again.');
    return { mediaId: 't2:' + frame.name, name: frame.name };
  }

  playback() {
    return this.frame && this.context()?.key === this.frame.key ? this.frame.data : null;
  }

  diagnostic() {
    const context = this.context();
    return context && context.key === this.report?.key ? this.report.reason : null;
  }

  async poll() {
    if (this.busy || this.stopped.signal.aborted) return;
    const context = this.context();
    let frame;
    let reason = null;
    if (context) {
      this.busy = true;
      try {
        frame = await sample(context.config, this.signal(), this.connect, context.mediaId.slice(3), this.now);
        if (frame?.mismatch) {
          reason = 'Grass Valley T2 has a different clip loaded.';
          frame = null;
        } else if (!frame) reason = 'Grass Valley T2 has no usable timing for the linked clip.';
      } catch {
        reason = 'Could not read Grass Valley T2 playback.';
      } finally {
        this.busy = false;
      }
    }
    if (this.stopped.signal.aborted || this.context()?.key !== context?.key) return;
    const changed = this.report?.key !== context?.key || this.report?.reason !== reason;
    this.report = context ? { key: context.key, reason } : null;
    const previous = this.frame;
    this.frame = frame ? { key: context.key, data: {
      connected: true, identified: true, ambiguous: false, itemId: context.itemId, mediaId: context.mediaId,
      observedAt: frame.observedAt, remaining: frame.remaining, playing: frame.playing,
    } } : null;
    if (frame || previous || (context && changed)) this.publish?.();
  }

  close() {
    clearInterval(this.timer);
    this.stopped.abort();
  }
}
