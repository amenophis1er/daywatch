// Loaded with `node --import` by test/status.test.js: no network. A connection that is not to a Unix socket (a path),
// a DNS lookup and fetch() are noted in DW_NET_LOG, one line each, and fail. The watcher's sockets (paths) are reached.
import fs from 'node:fs';
import net from 'node:net';
import dns from 'node:dns';

const note = (what) => fs.appendFileSync(process.env.DW_NET_LOG, `${what}\n`);
const toPath = (o) => (typeof o === 'string' && !/^\d+$/.test(o)) || (o && typeof o === 'object' && typeof o.path === 'string');
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  const first = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (!toPath(first)) {
    note(`connect ${JSON.stringify(typeof first === 'object' ? { host: first?.host, port: first?.port } : first)}`);
    throw new Error('no network in this test');
  }
  return connect.apply(this, args);
};
const refuse = (what) => (host) => { note(`${what} ${host}`); throw new Error('no network in this test'); };
dns.lookup = refuse('dns.lookup');
dns.promises.lookup = refuse('dns.promises.lookup');
dns.resolve = refuse('dns.resolve');
globalThis.fetch = async (url) => { note(`fetch ${url}`); throw new Error('no network in this test'); };
