/* tests.js
 *
 * Unit tests for the module
 *
 * Framework: node:test
 * Assertions: node:assert
 */

import { describe, it, mock, before, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import net from 'node:net';
import { once } from 'node:events';
import { OscTcpPort } from '@companion-app/osc';
import { readOscPacket, writeOscPacket } from '@companion-app/osc/codec';
import { slip } from '@companion-app/osc/framing';
import * as helpers from './helpers.js';
import { onMessageReceived } from './osc-feedback.js';
import { OSCUDPClient } from './osc-udp.js';
import { OSCTCPClient } from './osc-tcp.js';
import { OSCRawClient } from './osc-raw.js';
import OSCInstance, { UpgradeScripts } from './osc.js';

// Silence the module logger from @companion-module/base
globalThis.COMPANION_LOGGER = () => {};

// A minimal stand-in for the host, implementing the InstanceContext interface from @companion-module/base/host-api
function createTestContext() {
	return {
		_isInstanceContext: true,
		id: 'test',
		label: 'test',
		upgradeScripts: [],
		updateStatus: mock.fn(),
		setActionDefinitions: mock.fn(),
		setFeedbackDefinitions: mock.fn(),
		setVariableDefinitions: mock.fn(),
		setVariableValues: mock.fn(),
		checkAllFeedbacks: mock.fn(),
	};
}

// Create an instance and run init, returning the instance and the definitions it reported to the host
async function initInstance(config) {
	const context = createTestContext();
	const instance = new OSCInstance(context);
	await instance.init(config);

	return {
		instance,
		context,
		actions: context.setActionDefinitions.mock.calls[0].arguments[0],
		feedbacks: context.setFeedbackDefinitions.mock.calls[0].arguments[0],
	};
}

const sendOnlyConfig = { host: '127.0.0.1', targetPort: 7700, protocol: 'udp', listen: false };

describe('helpers.js', () => {
	describe('resolveHostname()', () => {
		it('resolves localhost and logs an info message', async () => {
			// Description: When the lookup succeeds, resolveHostname should resolve with the address and log.
			const root = { log: mock.fn() };

			const result = await helpers.resolveHostname(root, 'localhost');

			assert.equal(result, '127.0.0.1');
			assert.ok(root.log.mock.callCount() > 0);

			const [level, msg] = root.log.mock.calls[0].arguments;
			assert.equal(level, 'info');
			assert.ok(msg.includes('Resolved localhost to 127.0.0.1'));
		});

		it('rejects when the lookup fails', async () => {
			// Description: The .invalid TLD is reserved and never resolves (RFC 6761), so resolveHostname should reject.
			const root = { log: mock.fn() };

			await assert.rejects(helpers.resolveHostname(root, 'nonexistent.invalid'));
			assert.equal(root.log.mock.callCount(), 0);
		});
	});

	describe('isValidIPAddress()', () => {
		it('returns true for a valid IPv4 address', () => {
			// Description: net.isIP returns 4 for IPv4, which should map to true.
			assert.equal(helpers.isValidIPAddress('192.168.1.10'), true);
		});

		it('returns true for a valid IPv6 address', () => {
			// Description: net.isIP returns 6 for IPv6, which should map to true.
			assert.equal(helpers.isValidIPAddress('2001:db8::1'), true);
		});

		it('returns false for an invalid IP string', () => {
			// Description: net.isIP returns 0 for invalid input, which should map to false.
			assert.equal(helpers.isValidIPAddress('not-an-ip'), false);
		});
	});

	describe('parseArguments()', () => {
		it('parses ints and floats correctly', () => {
			// Description: Whole numbers become ints, decimals become floats.
			const { args, error } = helpers.parseArguments('1 2 3.5 -7 -8.25 0');
			assert.equal(error, undefined);
			assert.deepEqual(args, [1, 2, 3.5, -7, -8.25, 0]);
		});

		it('parses unquoted strings and strips quotes/apostrophes', () => {
			// Description: Non-numeric tokens remain strings; quotes and apostrophes are removed.
			const { args, error } = helpers.parseArguments('hello \'world\' "test"');
			assert.equal(error, undefined);
			assert.deepEqual(args, ['hello', 'world', 'test']);
		});

		it('parses quoted strings with spaces as a single argument', () => {
			// Description: A token starting with " should be combined until a closing " is found.
			const { args, error } = helpers.parseArguments('"hello world" 123');
			assert.equal(error, undefined);
			assert.deepEqual(args, ['hello world', 123]);
		});

		it('supports smart quotes by converting them to normal quotes', () => {
			// Description: “ ” should be converted to " so quoted parsing works.
			const { args, error } = helpers.parseArguments('“hello world” 5');
			assert.equal(error, undefined);
			assert.deepEqual(args, ['hello world', 5]);
		});

		it('returns an error on unmatched quotes', () => {
			// Description: If a quoted string never closes, parseArguments returns {error}.
			const { args, error } = helpers.parseArguments('"hello world 123');
			assert.equal(args, undefined);
			assert.equal(typeof error, 'string');
			assert.ok(error.includes('Unmatched quote'));
		});

		it('ignores extra whitespace tokens', () => {
			// Description: Multiple spaces should not create empty args.
			const { args, error } = helpers.parseArguments('1   2     "a b"    c');
			assert.equal(error, undefined);
			assert.deepEqual(args, [1, 2, 'a b', 'c']);
		});
	});

	describe('evaluateComparison()', () => {
		it('supports equal', () => {
			// Description: Strict equality.
			assert.equal(helpers.evaluateComparison(5, 5, 'equal'), true);
			assert.equal(helpers.evaluateComparison(5, 6, 'equal'), false);
		});

		it('supports notequal', () => {
			// Description: Strict inequality.
			assert.equal(helpers.evaluateComparison(5, 6, 'notequal'), true);
			assert.equal(helpers.evaluateComparison(5, 5, 'notequal'), false);
		});

		it('supports greaterthan / lessthan', () => {
			// Description: Numeric comparisons.
			assert.equal(helpers.evaluateComparison(10, 5, 'greaterthan'), true);
			assert.equal(helpers.evaluateComparison(1, 5, 'greaterthan'), false);

			assert.equal(helpers.evaluateComparison(1, 5, 'lessthan'), true);
			assert.equal(helpers.evaluateComparison(10, 5, 'lessthan'), false);
		});

		it('supports greaterthanequal / lessthanequal', () => {
			// Description: Inclusive numeric comparisons.
			assert.equal(helpers.evaluateComparison(5, 5, 'greaterthanequal'), true);
			assert.equal(helpers.evaluateComparison(4, 5, 'greaterthanequal'), false);

			assert.equal(helpers.evaluateComparison(5, 5, 'lessthanequal'), true);
			assert.equal(helpers.evaluateComparison(6, 5, 'lessthanequal'), false);
		});

		it('returns false for unknown comparisons', () => {
			// Description: Default branch should be false.
			assert.equal(helpers.evaluateComparison(1, 1, 'doesnotexist'), false);
		});
	});

	describe('integer and range validation helpers', () => {
		describe('clampInt()', () => {
			it('accepts numeric input, truncates decimals, and returns value within bounds', () => {
				// Description: clampInt normalizes numeric input and enforces inclusive bounds.
				assert.equal(helpers.clampInt('5', 0, 10), 5);
				assert.equal(helpers.clampInt(5.9, 0, 10), 5);
				assert.equal(helpers.clampInt(-3.1, -10, 0), -3);
			});

			it('rejects non-numeric, infinite, or out-of-range values', () => {
				// Description: clampInt returns null for invalid or out-of-range values.
				assert.equal(helpers.clampInt('nope', 0, 10), null);
				assert.equal(helpers.clampInt(Infinity, 0, 10), null);
				assert.equal(helpers.clampInt(-1, 0, 10), null);
				assert.equal(helpers.clampInt(11, 0, 10), null);
			});
		});
	});

	describe('hexadecimal parsing helpers (used for MIDI + blob handling)', () => {
		describe('parseHexByte()', () => {
			it('parses a single hexadecimal byte with optional 0x prefix', () => {
				// Description: Accepts 1–2 hex digits and optional 0x prefix.
				assert.equal(helpers.parseHexByte('A'), 0x0a);
				assert.equal(helpers.parseHexByte('0A'), 0x0a);
				assert.equal(helpers.parseHexByte('0x0a'), 0x0a);
				assert.equal(helpers.parseHexByte('ff'), 0xff);
			});

			it('rejects invalid hexadecimal byte representations', () => {
				// Description: Rejects empty, oversized, or non-hex strings.
				assert.equal(helpers.parseHexByte(''), null);
				assert.equal(helpers.parseHexByte('0x'), null);
				assert.equal(helpers.parseHexByte('100'), null);
				assert.equal(helpers.parseHexByte('GG'), null);
				assert.equal(helpers.parseHexByte('0xGG'), null);
			});
		});

		describe('parseHexBytes()', () => {
			it('parses multiple hex bytes into a Buffer when length matches', () => {
				// Description: Returns a Buffer only when the number of bytes matches expectedLen.
				const buf = helpers.parseHexBytes('00 90 45 65', 4);
				assert.equal(Buffer.isBuffer(buf), true);
				assert.equal(buf.equals(Buffer.from([0x00, 0x90, 0x45, 0x65])), true);
			});

			it('accepts comma-separated and irregularly spaced hex byte lists', () => {
				// Description: Normalizes commas and whitespace before parsing.
				const buf = helpers.parseHexBytes('00, 90,   45  65', 4);
				assert.equal(buf.equals(Buffer.from([0x00, 0x90, 0x45, 0x65])), true);
			});

			it('rejects input when byte count does not match expected length', () => {
				// Description: Ensures exact byte length for fixed-size MIDI messages.
				assert.equal(helpers.parseHexBytes('00 90 45', 4), null);
				assert.equal(helpers.parseHexBytes('00 90 45 65 01', 4), null);
			});

			it('rejects input when any token is not a valid hex byte', () => {
				// Description: Any invalid byte invalidates the entire sequence.
				assert.equal(helpers.parseHexBytes('00 90 GG 65', 4), null);
			});
		});
	});

	describe('MIDI message classification helpers', () => {
		describe('midiTypeFromStatus()', () => {
			it('maps MIDI status byte high nibble to a semantic message type', () => {
				// Description: Identifies MIDI message types independent of channel.
				assert.equal(helpers.midiTypeFromStatus(0x90), 'noteon');
				assert.equal(helpers.midiTypeFromStatus(0x80), 'noteoff');
				assert.equal(helpers.midiTypeFromStatus(0xb3), 'cc');
				assert.equal(helpers.midiTypeFromStatus(0xc0), 'program');
				assert.equal(helpers.midiTypeFromStatus(0xe0), 'pitchbend');
				assert.equal(helpers.midiTypeFromStatus(0xa0), 'polyaftertouch');
				assert.equal(helpers.midiTypeFromStatus(0xd0), 'channelpressure');
			});

			it('returns "unknown" for unsupported or system status bytes', () => {
				// Description: System Common / System Realtime messages are not mapped here.
				assert.equal(helpers.midiTypeFromStatus(0x00), 'unknown');
				assert.equal(helpers.midiTypeFromStatus(0xf0), 'unknown');
			});
		});
	});

	describe('setupOSC()', () => {
		function createInstance(config, targetHost) {
			return { config, targetHost, updateStatus: mock.fn() };
		}

		it('creates an OSCUDPClient when protocol is udp', () => {
			const instance = createInstance(
				{ protocol: 'udp', targetPort: 8000, feedbackPort: 8001, listen: true },
				'1.2.3.4',
			);

			helpers.setupOSC(instance);

			assert.ok(instance.client instanceof OSCUDPClient);
			assert.equal(instance.client.root, instance);
			assert.equal(instance.client.host, '1.2.3.4');
			assert.equal(instance.client.remotePort, 8000); // destination
			assert.equal(instance.client.localPort, 8001); // bound local port when listening
			assert.equal(instance.client.listen, true);
			assert.equal(instance.updateStatus.mock.callCount(), 0);
		});

		it('creates an OSCTCPClient when protocol is tcp', () => {
			const instance = createInstance({ protocol: 'tcp', targetPort: 10000, listen: false }, 'example.local');

			helpers.setupOSC(instance);

			assert.ok(instance.client instanceof OSCTCPClient);
			assert.equal(instance.client.host, 'example.local');
			assert.equal(instance.client.port, 10000);
			assert.equal(instance.client.listen, false);
		});

		it('creates an OSCRawClient when protocol is tcp-raw', () => {
			const instance = createInstance({ protocol: 'tcp-raw', targetPort: 7777, listen: true }, '10.0.0.1');

			helpers.setupOSC(instance);

			assert.ok(instance.client instanceof OSCRawClient);
			assert.equal(instance.client.host, '10.0.0.1');
			assert.equal(instance.client.port, 7777);
			assert.equal(instance.client.listen, true);
		});

		it('sets client null and marks bad_config for unknown protocol', () => {
			const instance = createInstance({ protocol: 'nope' }, 'x');

			helpers.setupOSC(instance);

			assert.equal(instance.client, null);
			assert.equal(instance.updateStatus.mock.callCount(), 1);
			assert.equal(instance.updateStatus.mock.calls[0].arguments[0], 'bad_config');
		});
	});
});

function createRoot() {
	return {
		log: mock.fn(),
		updateStatus: mock.fn(),
		setVariableValues: mock.fn(),
		checkAllFeedbacks: mock.fn(),
		onDataReceived: {},
	};
}

const lastStatus = (root) => root.updateStatus.mock.calls.at(-1)?.arguments[0];
const allVariables = (root) => Object.assign({}, ...root.setVariableValues.mock.calls.map((c) => c.arguments[0]));

async function waitFor(check, what = 'condition') {
	const start = Date.now();
	while (!check()) {
		if (Date.now() - start > 2000) throw new Error(`Timed out waiting for ${what}`);
		await new Promise((resolve) => setTimeout(resolve, 5));
	}
}

// A port that is free, for the module to bind or for nothing to be listening on
async function freePort() {
	const server = net.createServer().listen(0, '127.0.0.1');
	await once(server, 'listening');
	const { port } = server.address();
	server.close();
	await once(server, 'close');
	return port;
}

const sentArgs = [
	{ type: 'i', value: 42 },
	{ type: 'f', value: 1 },
	{ type: 's', value: 'hello world' },
	{ type: 'T' },
	{ type: 'F' },
	{ type: 'b', value: Buffer.from([0x63, 0x61, 0x74, 0x21]) },
	{ type: 'm', value: Buffer.from([0x00, 0x90, 0x45, 0x65]) },
];

// The arguments as they are read back
const receivedArgs = [
	{ type: 'i', value: 42 },
	{ type: 'f', value: 1 },
	{ type: 's', value: 'hello world' },
	{ type: 'T', value: true },
	{ type: 'F', value: false },
	{ type: 'b', value: new Uint8Array([0x63, 0x61, 0x74, 0x21]) },
	{ type: 'm', value: new Uint8Array([0x00, 0x90, 0x45, 0x65]) },
];

const replyBundle = writeOscPacket({
	timeTag: { raw: [0, 1] },
	packets: [
		{ address: '/a', args: [{ type: 'i', value: 10 }] },
		{ address: '/f', args: [{ type: 'f', value: 1.5 }] },
		{
			timeTag: { raw: [0, 1] },
			packets: [{ address: '/nested', args: [{ type: 's', value: 'deep' }] }],
		},
	],
});

describe('osc-feedback.js', () => {
	describe('onMessageReceived()', () => {
		it('stores the arguments and updates the variables', () => {
			const root = createRoot();
			onMessageReceived(root, { address: '/test', args: receivedArgs });

			assert.deepEqual(root.onDataReceived['/test'], receivedArgs);
			assert.equal(root.checkAllFeedbacks.mock.callCount(), 1);

			const variables = root.setVariableValues.mock.calls[0].arguments[0];
			assert.equal(variables.latest_received_path, '/test');
			assert.deepEqual(
				variables.latest_received_args,
				receivedArgs.map((a) => a.value),
			);
			assert.ok(variables.latest_received_raw.startsWith('/test 42 1 hello world true false'));
		});

		it('stores a message without arguments as a null argument', () => {
			const root = createRoot();
			onMessageReceived(root, { address: '/empty', args: [] });

			assert.deepEqual(root.onDataReceived['/empty'], [{ type: 'i', value: null }]);
			const variables = root.setVariableValues.mock.calls[0].arguments[0];
			assert.equal(variables.latest_received_raw, '/empty');
			assert.equal(variables.latest_received_args, undefined);
		});

		it('converts int64 values, which are read as bigints', () => {
			const root = createRoot();
			onMessageReceived(root, {
				address: '/long',
				args: [
					{ type: 'h', value: 5n },
					{ type: 'h', value: 2n ** 60n },
				],
			});

			assert.deepEqual(root.onDataReceived['/long'], [
				{ type: 'h', value: 5 },
				{ type: 'h', value: '1152921504606846976' },
			]);
			// Logged without throwing on the bigints
			assert.equal(
				root.log.mock.calls.some((c) => c.arguments[0] === 'error'),
				false,
			);
		});
	});
});

describe('transports', () => {
	let cleanup = [];
	afterEach(async () => {
		for (const fn of cleanup.reverse()) await fn();
		cleanup = [];
	});

	const track = (client) => {
		cleanup.push(() => client.closeConnection());
		return client;
	};

	// A device listening for UDP, recording what it receives
	async function udpDevice() {
		const socket = dgram.createSocket('udp4');
		const received = [];
		socket.on('message', (msg, rinfo) =>
			received.push({ packet: readOscPacket(msg, { lenientAddresses: true }), rinfo }),
		);
		socket.bind(0, '127.0.0.1');
		await once(socket, 'listening');
		cleanup.push(() => socket.close());
		return { socket, received, port: socket.address().port };
	}

	// A device accepting TCP connections, recording the raw data it receives
	async function tcpDevice() {
		const server = net.createServer();
		const sockets = [];
		const chunks = [];
		server.on('connection', (socket) => {
			sockets.push(socket);
			socket.on('data', (data) => chunks.push(data));
		});
		server.listen(0, '127.0.0.1');
		await once(server, 'listening');
		cleanup.push(async () => {
			for (const socket of sockets) socket.destroy();
			server.close();
		});
		return { server, sockets, chunks, port: server.address().port, data: () => Buffer.concat(chunks) };
	}

	describe('UDP', () => {
		it('sends typed arguments to the target', async () => {
			const device = await udpDevice();
			const root = createRoot();
			const client = track(new OSCUDPClient(root, '127.0.0.1', device.port, undefined, false));

			// Opens the connection on demand
			await client.sendCommand('/test', sentArgs);
			assert.equal(lastStatus(root), 'ok');

			await waitFor(() => device.received.length === 1, 'the message');
			assert.deepEqual(device.received[0].packet, { address: '/test', args: receivedArgs });

			const variables = allVariables(root);
			assert.equal(variables.latest_sent_path, '/test');
			assert.ok(variables.latest_sent_raw.startsWith('/test 42 1 hello world'));
		});

		it('accepts addresses without a leading slash', async () => {
			const device = await udpDevice();
			const client = track(new OSCUDPClient(createRoot(), '127.0.0.1', device.port, undefined, false));

			await client.sendCommand('noslash', [{ type: 'i', value: 1 }]);
			await waitFor(() => device.received.length === 1, 'the message');
		});

		it('rejects invalid arguments, without sending them', async () => {
			const device = await udpDevice();
			const client = track(new OSCUDPClient(createRoot(), '127.0.0.1', device.port, undefined, false));

			await assert.rejects(client.sendCommand('/bad', [{ type: 'i', value: 'abc' }]));
			await client.sendCommand('/good', []);

			await waitFor(() => device.received.length === 1, 'the message');
			assert.equal(device.received[0].packet.address, '/good');
		});

		it('rejects a send which fails, without failing the connection', async () => {
			const root = createRoot();
			const client = track(new OSCUDPClient(root, '127.0.0.1', 0, undefined, false));

			await assert.rejects(client.sendCommand('/test', []));
			assert.equal(client.isConnected(), true);
			assert.equal(lastStatus(root), 'ok');
		});

		it('lets several instances listen on the same source port', async () => {
			const localPort = await freePort();
			const first = track(new OSCUDPClient(createRoot(), '127.0.0.1', 9000, localPort, true));
			const second = track(new OSCUDPClient(createRoot(), '127.0.0.1', 9000, localPort, true));

			await first.openConnection();
			await second.openConnection();
		});

		it('receives replies from the fixed source port when listening, including bundles', async () => {
			const device = await udpDevice();
			device.socket.on('message', (_msg, rinfo) => device.socket.send(replyBundle, rinfo.port, rinfo.address));

			const localPort = await freePort();
			const root = createRoot();
			const client = track(new OSCUDPClient(root, '127.0.0.1', device.port, localPort, true));
			await client.openConnection();
			await client.sendCommand('/ping', []);

			await waitFor(() => root.onDataReceived['/nested'], 'the reply');
			assert.equal(device.received[0].rinfo.port, localPort);
			assert.deepEqual(root.onDataReceived['/a'], [{ type: 'i', value: 10 }]);
			assert.deepEqual(root.onDataReceived['/f'], [{ type: 'f', value: 1.5 }]);
			assert.deepEqual(root.onDataReceived['/nested'], [{ type: 's', value: 'deep' }]);
			assert.equal(root.checkAllFeedbacks.mock.callCount(), 3);

			const variables = allVariables(root);
			assert.equal(variables.latest_received_client, '127.0.0.1');
			assert.equal(variables.latest_received_port, device.port);
			assert.equal(variables.latest_received_path, '/nested');
		});

		it('ignores replies when not listening', async () => {
			const device = await udpDevice();
			device.socket.on('message', (_msg, rinfo) => device.socket.send(replyBundle, rinfo.port, rinfo.address));

			const root = createRoot();
			const client = track(new OSCUDPClient(root, '127.0.0.1', device.port, undefined, false));
			await client.sendCommand('/ping', []);

			await waitFor(() => allVariables(root).latest_received_client, 'the reply');
			assert.deepEqual(root.onDataReceived, {});
			assert.equal(root.checkAllFeedbacks.mock.callCount(), 0);
		});

		it('fails when the listen port is invalid', async () => {
			const root = createRoot();
			const client = track(new OSCUDPClient(root, '127.0.0.1', 9000, 'abc', true));

			await assert.rejects(client.openConnection(), /localPort must be a valid UDP port/);
			assert.equal(lastStatus(root), 'connection_failure');
			assert.equal(client.isConnected(), false);
		});

		it('fails when the listen port is in use', async () => {
			const device = await udpDevice();
			const root = createRoot();
			const client = track(new OSCUDPClient(root, '127.0.0.1', 9000, device.port, true));

			await assert.rejects(client.openConnection(), /EADDRINUSE/);
			assert.equal(lastStatus(root), 'connection_failure');
			assert.equal(client.isConnected(), false);
		});
	});

	describe('TCP (SLIP)', () => {
		it('sends SLIP framed packets', async () => {
			const device = await tcpDevice();
			const root = createRoot();
			const client = track(new OSCTCPClient(root, '127.0.0.1', device.port, false));

			await client.sendCommand('/test', sentArgs);
			assert.equal(lastStatus(root), 'ok');

			const expected = slip.encode(writeOscPacket({ address: '/test', args: sentArgs }));
			await waitFor(() => device.data().length >= expected.length, 'the message');

			const data = device.data();
			assert.equal(data[0], 0xc0);
			assert.equal(data.at(-1), 0xc0);
			assert.deepEqual(new Uint8Array(data), expected);
		});

		it('receives packets split across chunks when listening', async () => {
			const device = await tcpDevice();
			const root = createRoot();
			const client = track(new OSCTCPClient(root, '127.0.0.1', device.port, true));
			await client.openConnection();
			await waitFor(() => device.sockets.length === 1, 'the connection');

			const framed = Buffer.from(slip.encode(replyBundle));
			device.sockets[0].write(framed.subarray(0, 10));
			await new Promise((resolve) => setTimeout(resolve, 20));
			device.sockets[0].write(framed.subarray(10));

			await waitFor(() => root.onDataReceived['/nested'], 'the reply');
			assert.deepEqual(root.onDataReceived['/a'], [{ type: 'i', value: 10 }]);
		});

		it('works with a device using @companion-app/osc', async () => {
			const device = await tcpDevice();
			const received = [];
			device.server.on('connection', (socket) => {
				const port = new OscTcpPort({ socket });
				port.on('message', (message) => {
					received.push(message);
					port.send({ address: '/reply', args: [{ type: 's', value: 'pong' }] });
				});
			});

			const root = createRoot();
			const client = track(new OSCTCPClient(root, '127.0.0.1', device.port, true));
			await client.sendCommand('/ping', [{ type: 'i', value: 1 }]);

			await waitFor(() => root.onDataReceived['/reply'], 'the reply');
			assert.deepEqual(received, [{ address: '/ping', args: [{ type: 'i', value: 1 }] }]);
			assert.deepEqual(root.onDataReceived['/reply'], [{ type: 's', value: 'pong' }]);
		});

		it('fails when the connection is refused', async () => {
			const root = createRoot();
			const client = track(new OSCTCPClient(root, '127.0.0.1', await freePort(), false));

			await assert.rejects(client.sendCommand('/test', []), /ECONNREFUSED/);
			assert.equal(lastStatus(root), 'connection_failure');
			assert.equal(client.isConnected(), false);
		});

		it('reconnects on the next send after the device disconnects', async () => {
			const device = await tcpDevice();
			const root = createRoot();
			const client = track(new OSCTCPClient(root, '127.0.0.1', device.port, false));
			await client.openConnection();
			await waitFor(() => device.sockets.length === 1, 'the connection');

			device.sockets[0].destroy();
			await waitFor(() => !client.isConnected(), 'the disconnection');
			assert.equal(lastStatus(root), 'disconnected');

			await client.sendCommand('/again', []);
			assert.equal(lastStatus(root), 'ok');
			await waitFor(() => device.sockets.length === 2 && device.chunks.length > 0, 'the message');
		});
	});

	describe('TCP (Raw)', () => {
		it('sends unframed packets, keeping the argument types', async () => {
			const device = await tcpDevice();
			const client = track(new OSCRawClient(createRoot(), '127.0.0.1', device.port, false));

			// A float with an integer value, which osc-js used to send as an int
			await client.sendCommand('/a', [{ type: 'f', value: 1 }]);

			const expected = Buffer.from('2f610000' + '2c660000' + '3f800000', 'hex');
			await waitFor(() => device.data().length >= expected.length, 'the message');
			assert.deepEqual(device.data(), expected);
		});

		it('sends OSC MIDI as MIDI', async () => {
			const device = await tcpDevice();
			const client = track(new OSCRawClient(createRoot(), '127.0.0.1', device.port, false));

			await client.sendCommand('/midi', [sentArgs[6]]);
			await waitFor(() => device.data().length >= 16, 'the message');
			assert.deepEqual(readOscPacket(device.data()).args, [receivedArgs[6]]);
		});

		it('receives several packets written back to back', async () => {
			const device = await tcpDevice();
			const root = createRoot();
			const client = track(new OSCRawClient(root, '127.0.0.1', device.port, true));
			await client.openConnection();
			await waitFor(() => device.sockets.length === 1, 'the connection');

			device.sockets[0].write(
				Buffer.concat([
					writeOscPacket({ address: '/one', args: [{ type: 'i', value: 1 }] }),
					writeOscPacket({ address: '/two', args: [] }),
					writeOscPacket({ address: '/three', args: receivedArgs }),
					// A bundle has no length, so continues to the end of the data
					replyBundle,
				]),
			);

			await waitFor(() => root.onDataReceived['/nested'], 'the messages');
			assert.deepEqual(root.onDataReceived['/one'], [{ type: 'i', value: 1 }]);
			assert.deepEqual(root.onDataReceived['/two'], [{ type: 'i', value: null }]);
			assert.deepEqual(root.onDataReceived['/nested'], [{ type: 's', value: 'deep' }]);
			assert.deepEqual(root.onDataReceived['/three'], receivedArgs);
		});

		it('logs malformed data, and carries on', async () => {
			const device = await tcpDevice();
			const root = createRoot();
			const client = track(new OSCRawClient(root, '127.0.0.1', device.port, true));
			await client.openConnection();
			await waitFor(() => device.sockets.length === 1, 'the connection');

			device.sockets[0].write(Buffer.from('#garbage'));
			await waitFor(
				() => root.log.mock.calls.some((c) => /malformed/.test(c.arguments[1])),
				'the malformed data to be logged',
			);

			device.sockets[0].write(writeOscPacket({ address: '/ok', args: [] }));
			await waitFor(() => root.onDataReceived['/ok'], 'the message');
			assert.equal(client.isConnected(), true);
		});
	});
});

describe('osc.js', () => {
	describe('init()', () => {
		it('creates the client on startup when listen is disabled', async () => {
			// Description: Regression for #95, the client must be created even without feedback enabled.
			const { instance, context } = await initInstance(sendOnlyConfig);

			assert.ok(instance.client instanceof OSCUDPClient);
			assert.equal(context.updateStatus.mock.calls.at(-1).arguments[0], 'ok');
		});

		it('reports bad_config when no host is set', async () => {
			const { instance, context } = await initInstance({ ...sendOnlyConfig, host: '' });

			assert.equal(instance.client, undefined);
			assert.equal(context.updateStatus.mock.calls.at(-1).arguments[0], 'bad_config');
		});
	});

	describe('definitions', () => {
		let definitions;
		before(async () => {
			definitions = await initInstance(sendOnlyConfig);
		});

		it('only references non-expression fields from isVisibleExpression', () => {
			// Description: Fields which can be expressions cannot be referenced by isVisibleExpression in API 2.0
			const groups = { ...definitions.actions, ...definitions.feedbacks };
			for (const [id, definition] of Object.entries(groups)) {
				for (const option of definition.options) {
					assert.equal(option.isVisible, undefined, `${id}.${option.id} uses isVisible`);
					if (!option.isVisibleExpression) continue;

					for (const [, ref] of option.isVisibleExpression.matchAll(/\$\(options:(\w+)\)/g)) {
						const target = definition.options.find((o) => o.id === ref);
						assert.ok(target, `${id}.${option.id} references missing option ${ref}`);
						assert.equal(target.disableAutoExpression, true, `${id}.${option.id} references expression field ${ref}`);
					}
				}
			}
		});
	});

	describe('osc_feedback_multi_specific', () => {
		let callback, instance;
		before(async () => {
			const definitions = await initInstance(sendOnlyConfig);
			callback = definitions.feedbacks.osc_feedback_multi_specific.callback;
			instance = definitions.instance;
		});

		const check = (args, options) => {
			instance.onDataReceived['/test'] = args;
			return callback({ id: 'fb', options: { path: '/test', index: 0, ...options } }, {});
		};

		it('compares numerically', async () => {
			const received = [{ type: 'f', value: 2.5 }];
			assert.equal(await check(received, { arguments: '2.5', comparison: 'equal' }), true);
			assert.equal(await check(received, { arguments: '2', comparison: 'greaterthan' }), true);
			assert.equal(await check(received, { arguments: '3', comparison: 'greaterthanequal' }), false);
			assert.equal(await check(received, { arguments: 'abc', comparison: 'equal' }), false);
		});

		it('compares as strings', async () => {
			const received = [{ type: 's', value: 'hello' }];
			assert.equal(await check(received, { arguments: 'hello', comparison: 'equal_string' }), true);
			assert.equal(await check(received, { arguments: 'world', comparison: 'notequal_string' }), true);
			assert.equal(await check([{ type: 's', value: '01' }], { arguments: '1', comparison: 'equal_string' }), false);
		});

		it('compares booleans as strings', async () => {
			assert.equal(await check([{ type: 'T', value: true }], { arguments: 'TRUE', comparison: 'equal_string' }), true);
			assert.equal(
				await check([{ type: 'F', value: false }], { arguments: 'true', comparison: 'equal_string' }),
				false,
			);
		});
	});
});

describe('upgrades.js', () => {
	const runScript = (script, { actions = [], feedbacks = [], config = null }) =>
		script({ currentConfig: config ?? {} }, { config, secrets: null, actions, feedbacks });

	const value = (v) => ({ isExpression: false, value: v });

	it('converts numeric text fields to numbers or expressions', () => {
		const result = runScript(UpgradeScripts[1], {
			actions: [
				{ id: 'a', controlId: 'c', actionId: 'send_int', options: { path: value('/x'), int: value('5') } },
				{ id: 'b', controlId: 'c', actionId: 'send_float', options: { path: value('/x'), float: value('$(local:a)') } },
				{ id: 'c', controlId: 'c', actionId: 'send_string', options: { string: value('5') } },
			],
			feedbacks: [
				{ id: 'd', controlId: 'c', feedbackId: 'osc_feedback_int', options: { arguments: value(3) } },
				{ id: 'e', controlId: 'c', feedbackId: 'osc_feedback_multi_specific', options: { index: value('1') } },
			],
		});

		assert.equal(result.updatedActions.length, 2);
		assert.deepEqual(result.updatedActions[0].options, { path: value('/x'), int: value(5) });
		assert.deepEqual(result.updatedActions[1].options.float, { isExpression: true, value: '$(local:a)' });

		assert.equal(result.updatedFeedbacks.length, 2);
		assert.deepEqual(result.updatedFeedbacks[0].options.arguments, value(3));
		assert.deepEqual(result.updatedFeedbacks[1].options.index, value(1));
	});

	it('merges the multi_specific comparison options', () => {
		const feedback = (id, args) => ({
			id,
			controlId: 'c',
			feedbackId: 'osc_feedback_multi_specific',
			options: {
				arguments: value(args),
				comparison_number: value('greaterthan'),
				comparison_string: value('notequal'),
			},
		});

		const result = runScript(UpgradeScripts[2], {
			feedbacks: [feedback('a', '5'), feedback('b', 'hello'), feedback('c', 'true')],
		});

		assert.equal(result.updatedFeedbacks.length, 3);
		assert.deepEqual(result.updatedFeedbacks[0].options, { arguments: value('5'), comparison: value('greaterthan') });
		assert.deepEqual(result.updatedFeedbacks[1].options, {
			arguments: value('hello'),
			comparison: value('notequal_string'),
		});
		assert.deepEqual(result.updatedFeedbacks[2].options.comparison, value('notequal_string'));
	});

	it('converts the target port config to a number', () => {
		const result = runScript(UpgradeScripts[3], { config: { host: 'x', targetPort: '7700' } });
		assert.deepEqual(result.updatedConfig, { host: 'x', targetPort: 7700 });

		assert.equal(runScript(UpgradeScripts[3], { config: { targetPort: '' } }).updatedConfig.targetPort, undefined);
		assert.equal(runScript(UpgradeScripts[3], { config: { targetPort: 7700 } }).updatedConfig, null);
		assert.equal(runScript(UpgradeScripts[3], {}).updatedConfig, null);
	});
});

describe('send_multiple', () => {
	let callback, instance;
	before(async () => {
		const definitions = await initInstance(sendOnlyConfig);
		callback = definitions.actions.send_multiple.callback;
		instance = definitions.instance;
	});

	const send = async (args) => {
		instance.client = { sendCommand: mock.fn(async () => {}) };
		await callback({ options: { path: '/test', arguments: args } }, {});
		const [path, sent] = instance.client.sendCommand.mock.calls[0].arguments;
		assert.equal(path, '/test');
		return sent;
	};

	it('sends space delimited arguments', async () => {
		assert.deepEqual(await send(`1 "Let's go" 2.5 true`), [
			{ type: 'i', value: 1 },
			{ type: 's', value: "Let's go" },
			{ type: 'f', value: 2.5 },
			{ type: 'T' },
		]);
	});

	it('sends a JSON array as the arguments', async () => {
		assert.deepEqual(await send('[1, "two", 2.5, true, false, null]'), [
			{ type: 'i', value: 1 },
			{ type: 's', value: 'two' },
			{ type: 'f', value: 2.5 },
			{ type: 'T' },
			{ type: 'F' },
		]);
	});

	it('treats JSON which is not an array as space delimited', async () => {
		assert.deepEqual(await send('5'), [{ type: 'i', value: 5 }]);
		assert.deepEqual(await send('[not json'), [
			{ type: 's', value: '[not' },
			{ type: 's', value: 'json' },
		]);
	});
});

describe('osc_feedback_value', () => {
	let callback, instance;
	before(async () => {
		const definitions = await initInstance(sendOnlyConfig);
		callback = definitions.feedbacks.osc_feedback_value.callback;
		instance = definitions.instance;
	});

	const check = (index) => callback({ id: 'fb', options: { path: '/test', index } }, {});

	it('returns null before anything is received', async () => {
		instance.onDataReceived = {};
		assert.equal(await check(0), null);
	});

	it('returns the value of the selected argument', async () => {
		instance.onDataReceived = {
			'/test': [
				{ type: 'i', value: 5 },
				{ type: 's', value: 'hi' },
				{ type: 'T', value: true },
				{ type: 'm', value: new Uint8Array([0x00, 0x90, 0x45, 0x65]) },
			],
		};
		assert.equal(await check(0), 5);
		assert.equal(await check(1), 'hi');
		assert.equal(await check(2), true);
		assert.equal(await check(3), '00904565');
		assert.equal(await check(4), null);
	});
});
