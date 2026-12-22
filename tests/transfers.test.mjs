import test, { before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, pbkdf2Sync } from 'node:crypto';
import { createRequire } from 'node:module';
import { readdir, readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const require = createRequire(new URL('../package.json', import.meta.url));
const { Miniflare } = require('miniflare');
const bundle = await build({
  stdin: {
    contents: 'import {handleApi} from "./worker/transfers.ts"; export default { fetch: handleApi };',
    resolveDir: process.cwd(),
  },
  platform: 'node',
  format: 'esm',
  bundle: true,
  write: false,
});
const pickupSecret = crypto.randomUUID();
const mf = new Miniflare({
  modules: true,
  script: bundle.outputFiles[0].text,
  compatibilityFlags: ['nodejs_compat'],
  compatibilityDate: '2026-05-15',
  bindings: {PICKUP_SECRET: pickupSecret},
  d1Databases: ['DB'],
  r2Buckets: ['BUCKET'],
  r2Persist: process.env.TEST_LARGE ? './.sites-runtime/large-test' : false,
  cf: false,
});
const api = 'https://parcel.example';
const pin = '053841';
const owner = 'first-sender';
const partSize = 8 * 1024 * 1024;
let DB, BUCKET;

after(() => mf.dispose());
beforeEach(async () => {
  await DB.prepare('DELETE FROM pickup_limits').run();
});
before(async () => {
  DB = await mf.getD1Database('DB');
  BUCKET = await mf.getR2Bucket('BUCKET');
  const folder = new URL('../drizzle/', import.meta.url);
  const files = (await readdir(folder)).filter(f => f.endsWith('.sql')).sort();
  assert.ok(files.length, 'Generate the migrations first');
  for (const file of files) {
    const sql = await readFile(new URL(file, folder), 'utf8');
    for (const query of sql.split('--> statement-breakpoint')) {
      if (query.trim()) await DB.prepare(query.trim()).run();
    }
  }
});

function call(path, data = {}, sender = owner) {
  const part = path.startsWith('part/');
  const form = path === 'download';
  const body = part ? data : form ? new URLSearchParams(data).toString() : JSON.stringify(data);
  const headers = {
    origin: api,
    'content-type': part ? 'application/octet-stream' : form ? 'application/x-www-form-urlencoded' : 'application/json',
    'content-length': String(Buffer.byteLength(body)),
  };
  if (typeof sender === 'string') headers['oai-authenticated-user-id'] = sender;
  else if (sender) Object.assign(headers, sender);
  return mf.dispatchFetch(api + '/api/' + path, { method: part ? 'PUT' : 'POST', headers, body });
}

async function ok(...args) {
  const response = await call(...args);
  const value = await response.text();
  assert.ok(response.ok, args[0] + ' (' + response.status + '): ' + value.slice(0, 150));
  return JSON.parse(value);
}

async function denied(...args) {
  const response = await call(...args);
  assert.ok(response.status >= 400 && response.status < 500, args[0] + ' returned ' + response.status);
  return response.status;
}

async function upload(bytes = Buffer.from('Parcel test')) {
  const name = 'project plan.pdf';
  const { id } = await ok('start', { name, size: bytes.length, pin });
  assert.ok(id);
  const parts = [];
  for (let offset = 0; offset < bytes.length; offset += partSize) {
    const part = await ok('part/' + id + '/' + (parts.length + 1), bytes.subarray(offset, offset + partSize));
    parts.push(part);
  }
  const start = Date.now();
  const ready = await ok('finish', { id, parts });
  assert.equal(ready.id, id);
  const ttl = 5 * 24 * 3600 * 1000;
  assert.ok(ready.expiresAt >= start + ttl - 1000 && ready.expiresAt <= Date.now() + ttl + 1000);
  return id;
}

test('rejects oversize, empty and malformed submissions', async () => {
  const input = { name: 'report.pdf', pin, size: 5_000_000_001 };
  await denied('start', input);
  await denied('start', { ...input, size: 0 });
  await denied('start', { ...input, size: 1, pin: 'bad' });
});

test('two-part download is byte-exact, invite and PIN required, ticket single use', async () => {
  const bytes = Buffer.alloc(partSize + 149, 81);
  bytes.fill(45, partSize);
  const id = await upload(bytes);
  const info = await ok('lookup', { id }, null);
  assert.ok(info.expiresAt > Date.now());
  assert.equal(info.name, undefined);
  await denied('unlock', { id, pin: '353842' }, null);
  await denied('unlock', { id: crypto.randomUUID(), pin }, null);
  await denied('download', { ticket: id }, null);
  const access = await ok('unlock', { id, pin }, null);
  assert.equal(access.name, 'project plan.pdf');
  assert.equal(access.size, bytes.length);
  assert.ok(access.ticket);
  const response = await call('download', { ticket: access.ticket }, null);
  assert.ok(response.ok, String(response.status));
  assert.match(response.headers.get('content-disposition') ?? '', /attachment/i);
  assert.ok(bytes.equals(Buffer.from(await response.arrayBuffer())), 'Download did not match original bytes');
  await denied('download', { ticket: access.ticket }, null);
  await ok('remove', { id });
});

test('only the uploader can see and remove a transfer', async () => {
  const id = await upload();
  assert.ok((await ok('mine')).transfers.some(t => t.id === id));
  assert.ok(!(await ok('mine', {}, 'second-sender')).transfers.some(t => t.id === id));
  await denied('remove', { id }, 'second-sender');
  await ok('lookup', { id });
  await ok('remove', { id });
  await denied('lookup', { id });
});

test('wrong PIN attempts trigger a temporary lockout', async () => {
  const id = await upload();
  let status;
  for (let i = 0; i < 10 && status !== 429; i++) {
    status = await denied('unlock', { id, pin: '960210' }, null);
  }
  assert.equal(status, 429);
  await ok('remove', { id });
});

test('expiry blocks an already issued ticket and cleanup removes only due files', async () => {
  const keep = await upload();
  const id = await upload();
  const { ticket } = await ok('unlock', { id, pin }, null);
  const keys = async () => (await BUCKET.list()).objects.map(obj => obj.key);
  const beforeKeys = await keys();
  assert.ok(beforeKeys.length >= 2);
  await DB.prepare('UPDATE transfers SET expires_at = ? WHERE id = ?').bind(Date.now() - 1, id).run();
  await denied('download', { ticket }, null);
  await denied('unlock', { id, pin }, null);
  await denied('lookup', { id }, null);
  await ok('cleanup', {}, null);
  const record = await DB.prepare('SELECT id FROM transfers WHERE id = ?').bind(id).first();
  assert.equal(record, null);
  assert.equal((await keys()).length, beforeKeys.length - 1);
  await ok('lookup', { id: keep });
  await ok('remove', { id: keep });
});

test('accepts exactly 5 GB and returns the full stream', { skip: !process.env.TEST_LARGE }, async () => {
  const { createHash } = await import('node:crypto');
  const size = 5_000_000_000;
  const { id } = await ok('start', {name: "full-transfer.bin", size, pin});
  const parts = [];
  const expected = createHash("sha256");
  const bytes = Buffer.alloc(partSize);
  for (let offset = 0; offset < size; offset += partSize) {
    const n = parts.length + 1;
    const chunk = bytes.fill(n % 251).subarray(0, Math.min(size - offset, partSize));
    expected.update(chunk);
    parts.push(await ok('part/' + id + '/' + n, chunk));
    if (n % 100 === 0) console.log(n, 'parts stored');
  }
  await ok('finish', {id, parts});
  const { ticket } = await ok('unlock', {id, pin}, null);
  const response = await call('download', {ticket}, null);
  assert.ok(response.ok);
  const actual = createHash("sha256");
  let count = 0;
  for await (const chunk of response.body) {
    count += chunk.length;
    actual.update(chunk);
  }
  assert.equal(count, size);
  assert.equal(actual.digest("hex"), expected.digest("hex"));
  await ok("remove", {id});
});

test("guest uploads cannot access other transfers and size restrictions still apply", async () => {
  const data = {name: "maximum.bin", size: 5_000_000_000, pin};
  assert.deepEqual((await ok("mine", {}, null)).transfers, []);
  const {id} = await ok("start", data);
  await denied("part/" + id + "/1", Buffer.from("too short"));
  await denied("part/" + id + "/598", Buffer.from("too far"));
  await denied("finish", {id, parts: []});
  await denied("lookup", {id}, null);
  await denied("remove", {id}, null);
  await ok("remove", {id});
});

test("parallel PIN entries cannot exceed the five-attempt limit", async () => {
  const id = await upload();
  const responses = await Promise.all(Array.from({length: 7}, () => denied("unlock", {id, pin: "000000"}, null)));
  assert.equal(responses.filter(status => status === 403).length, 5);
  assert.equal(responses.filter(status => status === 429).length, 2);
  await ok("remove", {id});
});

async function uploadPickup(bytes, sender = owner) {
  const data = { name: 'pickup.bin', size: bytes.length, mode: 'pickup' };
  const { id, pin } = await ok('start', data, sender);
  assert.match(pin, /^\d{6}$/);
  const part = await ok('part/' + id + '/1', bytes, sender);
  await ok('finish', { id, parts: [part] }, sender);
  return { id, pin };
}

test('guests download exact bytes with the pickup PIN alone or the invite and PIN', async () => {
  const original = Buffer.from([0, 13, 10, 65, 128, 255]);
  const file = await uploadPickup(original);
  for (const input of [{ pin: file.pin }, file]) {
    const grant = await ok('unlock', input, null);
    assert.equal(grant.name, 'pickup.bin');
    assert.equal(grant.size, original.length);
    const response = await call('download', { ticket: grant.ticket }, null);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), original);
    await denied('download', { ticket: grant.ticket }, null);
  }
  await ok('remove', { id: file.id });
  await denied('unlock', { pin: file.pin }, null);
});

test('pickup PINs stay bound to their file when using a shortcut', async () => {
  const first = await uploadPickup(Buffer.from('one'));
  const second = await uploadPickup(Buffer.from('two'), 'second-sender');
  assert.notEqual(first.pin, second.pin);
  await denied('unlock', { id: first.id, pin: second.pin }, null);
  await denied('unlock', { id: second.id }, null);
  await ok('remove', { id: first.id });
  await ok('remove', { id: second.id }, 'second-sender');
});

test('original six-digit invite PINs still need their link', async () => {
  const id = await upload();
  assert.equal((await ok('lookup', { id }, null)).digits, 6);
  assert.equal(await denied('unlock', { pin }, null), 403);
  await ok('unlock', { id, pin }, null);
  await ok('remove', { id });
});

// Reproduce stored PINs with a leading zero without relying on random generation.
for (const code of ['012345', '012345678901']) {
  test(code.length + '-digit pickup with a leading zero works directly and by invite', async () => {
    const bytes = Buffer.from('Stored pickup');
    const id = await upload(bytes);
    const prefix = code.length === 6 ? '6:' : '';
    const key = prefix + createHmac('sha256', pickupSecret).update('pin:' + code).digest('hex');
    const hash = pbkdf2Sync(code, id, 100_000, 32, 'sha256').toString('hex');
    await DB.prepare('UPDATE transfers SET pickup_hash=?, pin_hash=? WHERE id=?').bind(key, hash, id).run();
    assert.equal((await ok('lookup', { id }, null)).digits, code.length);
    assert.equal((await ok('mine')).transfers.find(t => t.id === id).digits, code.length);
    if (code.length === 12) {
      assert.equal(await denied('unlock', { pin: code.slice(0, 6) }, null), 403);
    }
    for (const input of [{ pin: code }, { id, pin: code }]) {
      const { ticket } = await ok('unlock', input, null);
      const response = await call('download', { ticket }, null);
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes);
    }
    await ok('remove', { id });
  });
}

test('incomplete, overlong and non-numeric PINs are rejected without truncation', async () => {
  const file = await uploadPickup(Buffer.from('PIN validation'));
  for (const invalid of [file.pin.slice(1), file.pin + '0', file.pin + file.pin + '0', '12345X', Number(file.pin)]) {
    assert.equal(await denied('unlock', { pin: invalid }, null), 400);
    assert.equal(await denied('unlock', { id: file.id, pin: invalid }, null), 400);
  }
  assert.equal(await denied('unlock', { pin: file.pin + file.pin }, null), 403);
  await ok('unlock', { pin: file.pin }, null);
  await ok('remove', { id: file.id });
});

test('expiry blocks a pickup PIN, its invite and outstanding download tickets', async () => {
  const file = await uploadPickup(Buffer.from('expires'));
  const { ticket } = await ok('unlock', { pin: file.pin }, null);
  await DB.prepare('UPDATE transfers SET expires_at=? WHERE id=?').bind(Date.now() - 1, file.id).run();
  await denied('unlock', { pin: file.pin }, null);
  await denied('unlock', file, null);
  await denied('download', { ticket }, null);
  await ok('cleanup', {}, null);
  assert.equal(await BUCKET.head(file.id), null);
});

test('a pickup PIN is generated by the server and is hidden from history and lookup', async () => {
  const data = await uploadPickup(Buffer.from("test"));
  const info = await ok('lookup', {id: data.id}, null);
  assert.equal(info.digits, 6);
  assert.equal(info.pin, undefined);
  const history = await ok('mine');
  const file = history.transfers.find(item => item.id === data.id);
  assert.equal(file.digits, 6);
  assert.equal(file.pin, undefined);
  const row = await DB.prepare("SELECT * FROM transfers WHERE id=?").bind(data.id).first();
  assert.notEqual(row.pickup_hash, data.pin);
  assert.notEqual(row.pin_hash, data.pin);
  await ok('remove', {id:data.id});
});

test('repeated incorrect pickup PINs are limited, then the limit expires', async () => {
  const file = await uploadPickup(Buffer.from("limit test"));
  const wrong = (file.pin[0] === "0" ? "1" : "0") + file.pin.slice(1);
  const visitor = { 'cf-connecting-ip': '192.0.2.7' };
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal(await denied('unlock', { pin: wrong }, visitor), 403);
  }
  assert.equal(await denied('unlock', { pin: file.pin }, visitor), 429);
  await DB.prepare("UPDATE pickup_limits SET reset_at=0").run();
  await ok("cleanup", {}, null);
  await ok("unlock", {pin:file.pin}, visitor);
  await ok("remove", {id: file.id});
});


test("a fresh browser can send without an account, a separate guest needs only the PIN", async () => {
  const bytes = Buffer.from("Hello from Parcel.");
  const response = await call("start", {name: "hello.txt", size: bytes.length, pin: "123456"}, null);
  assert.equal(response.status, 200);
  const {id, pin: pickup} = await response.json();
  assert.match(pickup, /^[0-9]{6}$/);
  const cookie = response.headers.get("set-cookie");
  assert.match(cookie, /; Secure; HttpOnly; SameSite=Lax/);
  const sender = {cookie:cookie.split(";")[0]};
  const other = {"x-parcel-client":"a".repeat(64)};
  const route = "part/" + id + "/1";
  await denied(route, bytes, other);
  const part = await ok(route, bytes, sender);
  await denied("finish", {id, parts:[part]}, other);
  await denied("unlock", {pin:pickup}, null);
  await ok("finish", {id, parts:[part]}, sender);
  assert.deepEqual((await ok("mine",{},other)).transfers, []);
  assert.deepEqual((await ok("mine",{},null)).transfers, []);
  assert.equal((await ok("mine",{},sender)).transfers[0].id, id);
  await denied("remove", {id}, other);
  await denied("remove", {id, pin:pickup}, null);
  await denied("download", {ticket:pickup}, null);
  for (const input of [{pin:pickup}, {id, pin:pickup}]) {
    const grant = await ok("unlock",input,null);
    const download = await call("download",{ticket:grant.ticket},null);
    assert.deepEqual(Buffer.from(await download.arrayBuffer()),bytes);
  }
  await ok("remove",{id},sender);
  await denied("unlock",{pin:pickup},null);
});

test("private tabs work when first-party cookies are blocked", async () => {
  const tab = {"x-parcel-client":"b".repeat(64)};
  const other = {"x-parcel-client":"c".repeat(64)};
  const sample = await uploadPickup(Buffer.from("Private tab"), tab);
  const {ticket} = await ok("unlock", {pin:sample.pin},null);
  assert.equal(await (await call("download",{ticket},null)).text(), "Private tab");
  assert.equal((await ok("mine",{},tab)).transfers.length, 1);
  assert.equal((await ok("mine",{},other)).transfers.length, 0);
  await denied("remove", {id:sample.id},other);
  await ok("remove", {id:sample.id},tab);
});
