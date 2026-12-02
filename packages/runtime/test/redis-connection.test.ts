import { EventEmitter } from 'node:events';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRedisConnector } from '../src/redis-connection';

class Connection extends EventEmitter {
  status = 'wait';
  connections = 0;
  pings = 0;
  connected: (() => void) | undefined;
  connect() {
    this.connections++;
    this.status = 'connecting';
    return new Promise<void>((resolve) => {
      this.connected = () => {
        this.status = 'ready';
        this.emit('ready');
        resolve();
      };
    });
  }
  async ping() {
    assert.equal(this.status, 'ready', 'Never issue offline commands');
    this.pings++;
    return 'PONG';
  }
}

test('concurrent cold requests wait for one Redis connection before executing commands', async () => {
  const client = new Connection();
  const connect = createRedisConnector(client);
  const first = connect();
  const second = connect();
  assert.equal(client.connections, 1);
  assert.equal(client.pings, 0);
  client.connected?.();
  await Promise.all([first, second]);
  assert.equal(client.pings, 1);
});

test('requests during automatic reconnection share the readiness wait without issuing another connect', async () => {
  const client = new Connection();
  client.status = 'reconnecting';
  const connect = createRedisConnector(client);
  const requests = [connect(), connect(), connect()];
  assert.equal(client.connections, 0);
  assert.equal(client.pings, 0);
  client.status = 'ready';
  client.emit('ready');
  await Promise.all(requests);
  assert.equal(client.pings, 1);
  assert.equal(client.listenerCount('ready'), 0);
});

test('failed reconnects refuse commands, remove listeners and allow a later healthy attempt', async () => {
  const client = new Connection();
  client.status = 'connecting';
  const connect = createRedisConnector(client);
  const rejected = assert.rejects(connect(), /connection unavailable/);
  client.emit('error', new Error('Network unavailable'));
  await rejected;
  assert.equal(client.pings, 0);
  for (const event of ['ready', 'error', 'end'])
    assert.equal(client.listenerCount(event), 0);
  client.status = 'ready';
  await connect();
  assert.equal(client.pings, 1);
});

test('a suspended connection that never becomes ready fails within its bounded wait', async () => {
  const client = new Connection();
  client.status = 'reconnecting';
  await assert.rejects(createRedisConnector(client, 10)(), /unavailable/);
  assert.equal(client.pings, 0);
  assert.equal(client.listenerCount('ready'), 0);
});
