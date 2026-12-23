import { InstanceBase, Regex } from '@companion-module/base';
import {
	resolveHostname,
	isValidIPAddress,
	parseArguments,
	evaluateComparison,
	setupOSC,
	clampInt,
	parseHexByte,
	parseHexBytes,
	midiTypeFromStatus,
} from './helpers.js';

export { UpgradeScripts } from './upgrades.js';

export default class OSCInstance extends InstanceBase {
	constructor(internal) {
		super(internal);
	}

	//Initialization
	async init(config) {
		this.targetHost;
		this.client;

		this.onDataReceived = {};

		// Share the connection setup with configUpdated, so startup behaves the same as saving the config
		await this.configUpdated(config);

		this.updateActions(); // export actions
		this.updateFeedbacks(); // export feedback
		this.updateVariables(); // export variables
	}
	// When module gets deleted
	async destroy() {
		this.log('debug', 'destroy');
		await this.client?.closeConnection();
		this.client = null;
	}

	async configUpdated(config) {
		this.config = config;

		if (this.client) {
			await this.client
				.closeConnection()
				.then(() => {
					this.client = null;
				})
				.catch((err) => {
					this.log('error', `${this.config.protocol} close error: ${err.message}`);
				});
		}

		let validate = false;
		if (!this.config.host) {
			this.updateStatus('bad_config');
			this.log('warn', 'No host specified in config (null)');
		} else if (!this.config.targetPort) {
			this.updateStatus('bad_config');
			this.log('warn', 'No targetPort specified in config (null)');
		} else if (!isValidIPAddress(this.config.host)) {
			await resolveHostname(this, this.config.host)
				.then((ip) => {
					this.targetHost = ip;
					validate = true;
				})
				.catch((err) => {
					this.log('error', `Unable to resolve hostname for ${this.config.host}: ${err.message}`);
					this.updateStatus('bad_config');
					validate = false;
				});
		} else {
			this.targetHost = this.config.host;
			validate = true;
		}

		if (!validate) {
			return;
		}

		setupOSC(this);

		this.setupListeners();
	}

	async setupListeners() {
		this.log('info', `Resetting Listeners..`);

		if (this.config.listen) {
			if (this.config.protocol && this.client && !this.client.isConnected()) {
				await this.client.openConnection().catch((err) => {
					this.log('error', err.message);
				});
			}
		} else {
			this.updateStatus('ok');
		}
	}

	// Return config fields for web config
	getConfigFields() {
		return [
			{
				type: 'textinput',
				id: 'host',
				label: 'Target Hostname or IP',
				width: 8,
				regex: Regex.HOSTNAME,
				minLength: 1,
			},
			{
				type: 'number',
				id: 'targetPort',
				label: 'Target Port',
				width: 4,
				default: 8000,
				min: 1,
				max: 65535,
			},
			{
				type: 'dropdown',
				id: 'protocol',
				label: 'Protocol',
				choices: [
					{ id: 'udp', label: 'UDP (Default)' },
					{ id: 'tcp', label: 'TCP' },
					{ id: 'tcp-raw', label: 'TCP (Raw)' },
				],
				default: 'udp',
				width: 4,
			},
			{
				type: 'checkbox',
				id: 'listen',
				label: 'Listen for Feedback',
				width: 4,
				default: false,
			},
			{
				type: 'textinput',
				id: 'feedbackPort',
				label: 'Source Port',
				width: 4,
				regex: Regex.PORT,
				isVisibleExpression: "$(options:listen) === true && $(options:protocol) === 'udp'",
			},
		];
	}

	updateActions() {
		const sendOscMessage = async (path, args) => {
			const args_json = JSON.stringify(args);

			this.log('debug', `Sending OSC [${this.config.protocol}] ${this.targetHost}:${this.config.targetPort} ${path}`);
			this.log('debug', `Sending Args ${args_json}`);

			await this.client
				.sendCommand(path, args)
				.then(() => {
					this.log('info', `${this.config.protocol} Command sent successfully. Path: ${path}, Args: ${args_json}`);
				})
				.catch((err) => {
					this.log('error', `Failed to send ${this.config.protocol} command: ${err.message}`);
				});
		};

		this.setActionDefinitions({
			send_blank: {
				name: 'Send message without arguments',
				description: 'Send an OSC message without arguments',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
				],
				callback: async (event) => {
					const path = String(event.options.path ?? '');

					sendOscMessage(path, []);
				},
			},
			send_int: {
				name: 'Send integer',
				description: 'Send a single integer value (type "i") as OSC argument',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
					{
						type: 'number',
						label: 'Value',
						id: 'int',
						default: 1,
						min: -2147483648,
						max: 2147483647,
						asInteger: true,
					},
				],
				callback: async (event) => {
					const path = String(event.options.path ?? '');

					sendOscMessage(path, [
						{
							type: 'i',
							value: event.options.int,
						},
					]);
				},
			},
			send_float: {
				name: 'Send float',
				description: 'Send a float (type "f") argument',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
					{
						type: 'number',
						label: 'Value',
						id: 'float',
						default: 1,
						min: -3.4028235e38,
						max: 3.4028235e38,
					},
				],
				callback: async (event) => {
					const path = String(event.options.path ?? '');

					sendOscMessage(path, [
						{
							type: 'f',
							value: event.options.float,
						},
					]);
				},
			},
			send_string: {
				name: 'Send string',
				description: 'Send a string (type "s") argument',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
					{
						type: 'textinput',
						label: 'Value',
						id: 'string',
						default: 'text',
						useVariables: true,
					},
				],
				callback: async (event) => {
					const path = String(event.options.path ?? '');
					const string = String(event.options.string ?? '');

					sendOscMessage(path, [
						{
							type: 's',
							value: '' + string,
						},
					]);
				},
			},
			send_multiple: {
				name: 'Send message with multiple arguments',
				description: 'Send a message with multiple arguments of different types (int, float, string, boolean)',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
					{
						type: 'textinput',
						label: 'Arguments',
						id: 'arguments',
						default: `1 "Let's go" 2.5`,
						useVariables: true,
						description:
							'Use a space delimited list of numbers, true, false or strings. Numbers without a decimal point are considered integer and numbers with a point are considered float.',
						expressionDescription:
							'Return either a space delimited string of numbers, true, false or strings, or an array of values such as [1, "two", true] to send each element as an argument.',
					},
				],
				callback: async (event) => {
					const path = String(event.options.path ?? '');
					const args = String(event.options.arguments ?? '');

					function tokenize(input) {
						if (!input || input.trim() === '') {
							return [];
						}
						// Normalize fancy quotes to standard double quotes
						input = input.replaceAll(/[\u201C\u201D\u201E\u201F]/g, '"');

						const regex = /(-?\d+(?:\.\d+)?)|true|false|"((?:[^"\\]|\\.)+)"|'((?:[^'\\]|\\.)+)'|\S+/g;
						const tokens = [];
						let match;

						while ((match = regex.exec(input)) !== null) {
							if (match[1] !== undefined && match[1].match(/\./)) {
								// Float
								tokens.push({ type: 'f', value: parseFloat(match[1]) });
							} else if (match[1] !== undefined && !match[1].match(/\./)) {
								// Integer
								tokens.push({ type: 'i', value: parseInt(match[1]) });
							} else if (match[2] !== undefined) {
								// Double-quoted string: include quotes as literal characters
								tokens.push({ type: 's', value: match[2].replace(/\\"/g, '"') });
							} else if (match[3] !== undefined) {
								// Single-quoted string: include quotes as literal characters
								tokens.push({ type: 's', value: match[3].replace(/\\'/g, "'") });
							} else if (match[0] === 'true') {
								tokens.push({ type: 'T' });
							} else if (match[0] === 'false') {
								tokens.push({ type: 'F' });
							} else {
								// Other non-space tokens: wrap as a string
								tokens.push({ type: 's', value: match[0] });
							}
						}

						return tokens;
					}

					// A JSON array (eg from an expression) provides the arguments directly
					function parseJsonArray(input) {
						try {
							const parsed = JSON.parse(input);
							return Array.isArray(parsed) ? parsed : null;
						} catch (e) {
							return null;
						}
					}

					function mapArgArray(arr) {
						return arr
							.filter((itm) => {
								const type = typeof itm;
								return type === 'string' || type === 'boolean' || type === 'number';
							})
							.map((itm) => {
								if (typeof itm === 'number') return { type: Number.isInteger(itm) ? 'i' : 'f', value: itm };
								else if (typeof itm === 'string') return { type: 's', value: itm };
								else if (itm === true) return { type: 'T' };
								else return { type: 'F' };
							});
					}

					const jsonArgs = parseJsonArray(args);
					sendOscMessage(path, jsonArgs ? mapArgArray(jsonArgs) : tokenize(args));
				},
			},
			send_boolean: {
				name: 'Send boolean',
				description: 'Send a boolean value as OSC True (type "T") or False (type "F")',
				options: [
					{
						type: 'static-text',
						label: 'Attention',
						value: 'The boolean type is non-standard and may only work with some receivers.',
						id: 'warning',
					},
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
					{
						type: 'checkbox',
						label: 'Value',
						id: 'value',
						default: false,
					},
				],
				callback: async (event) => {
					const path = String(event.options.path ?? '');
					let type = 'F';
					if (event.options.value === true) {
						type = 'T';
					}

					sendOscMessage(path, [
						{
							type,
						},
					]);
				},
			},
			send_blob: {
				name: 'Send blob',
				description: 'Sends an OSC blob argument (type "b"). You can provide the blob data as Base64 or Hex.',
				options: [
					{
						type: 'static-text',
						label: 'Attention',
						value: 'The blob type is non-standard and may only work with some receivers.',
						id: 'warning',
					},
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
					{
						type: 'textinput',
						label: 'Blob Data (Base64)',
						id: 'blob',
						default: '',
						useVariables: true,
						isVisibleExpression: '$(options:hexswitch) === false',
					},
					{
						type: 'textinput',
						label: 'Blob Data (Hex)',
						id: 'blob_hex',
						default: '0A0B0C',
						useVariables: true,
						isVisibleExpression: '$(options:hexswitch) === true',
					},
					{
						type: 'checkbox',
						label: 'Use Hex',
						id: 'hexswitch',
						default: false,
						disableAutoExpression: true,
					},
				],
				callback: async (event) => {
					const path = String(event.options.path ?? '');
					const blob = String(event.options.blob ?? '');
					const blob_hex = String(event.options.blob_hex ?? '');

					let blobBuffer;

					if (event.options.hexswitch === true) {
						// Convert Hex string to a Buffer
						blobBuffer = Buffer.from(blob_hex.replace(/[\s,]/g, ''), 'hex');

						if (!blobBuffer) {
							this.log('error', `Invalid blob data: ${blob_hex}`);
							return;
						}
					} else {
						// Convert Base64 string to a Buffer
						blobBuffer = Buffer.from(blob.replace(/[\s,]/g, ''), 'base64');

						if (!blobBuffer) {
							this.log('error', `Invalid blob data: ${blob}`);
							return;
						}
					}

					sendOscMessage(path, [
						{
							type: 'b', // OSC blob type
							value: blobBuffer,
						},
					]);
				},
			},
			send_midi: {
				name: 'Send MIDI message (OSC MIDI)',
				description:
					'Sends an OSC MIDI argument (type "m") containing 4 bytes: portId, status, data1, data2. Supports friendly MIDI modes or raw hex',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
					{
						type: 'dropdown',
						label: 'Mode',
						id: 'mode',
						default: 'noteon',
						disableAutoExpression: true,
						choices: [
							{ id: 'noteon', label: 'Note On' },
							{ id: 'noteoff', label: 'Note Off' },
							{ id: 'cc', label: 'Control Change (CC)' },
							{ id: 'program', label: 'Program Change' },
							{ id: 'pitchbend', label: 'Pitch Bend' },
							{ id: 'polyaftertouch', label: 'Poly Aftertouch' },
							{ id: 'channelpressure', label: 'Channel Pressure' },
							{ id: 'raw', label: 'Raw (4 bytes hex)' },
						],
					},
					{
						type: 'number',
						label: 'MIDI Port ID (0-255)',
						id: 'portId',
						default: 0,
						asInteger: true,
						min: 0,
						max: 255,
						isVisibleExpression: "$(options:mode) !== 'raw'",
						description:
							'OSC MIDI has a leading "port" byte. Leave 0 unless you know your receiver expects something else.',
					},
					{
						type: 'number',
						label: 'Channel (1-16)',
						id: 'channel',
						default: 1,
						min: 1,
						max: 16,
						asInteger: true,
						isVisibleExpression: "$(options:mode) !== 'raw'",
					},
					{
						type: 'number',
						label: 'Data 1 (Note/CC/Program)',
						id: 'data1',
						default: 69,
						min: 0,
						max: 127,
						asInteger: true,
						isVisibleExpression: "$(options:mode) !== 'raw' && $(options:mode) !== 'pitchbend'",
						description:
							'Note On/Off: Note number (0-127). CC: Controller number (0-127). Program: Program number (0-127).',
					},
					{
						type: 'number',
						label: 'Data 2 (Velocity/Value)',
						id: 'data2',
						default: 100,
						min: 0,
						max: 127,
						asInteger: true,
						isVisibleExpression:
							"$(options:mode) !== 'raw' && $(options:mode) !== 'program' && $(options:mode) !== 'channelpressure' && $(options:mode) !== 'pitchbend'",
						description: 'Note On/Off: Velocity (0-127). CC: Value (0-127). Poly Aftertouch: Pressure (0-127).',
					},
					{
						type: 'number',
						label: 'Pitch Bend (center 0; range -8192..8191)',
						id: 'pitch',
						default: 0,
						min: -8192,
						max: 8191,
						asInteger: true,
						isVisibleExpression: "$(options:mode) === 'pitchbend'",
					},
					{
						type: 'textinput',
						label: 'Raw bytes (4 hex bytes, e.g. "00 90 45 65")',
						id: 'rawHex',
						default: '00 90 45 65',
						useVariables: true,
						isVisibleExpression: "$(options:mode) === 'raw'",
					},
				],
				callback: async (event) => {
					const path = String(event.options.path ?? '');
					const mode = event.options.mode;

					if (mode === 'raw') {
						const rawHex = String(event.options.rawHex ?? '');
						const buf = parseHexBytes(rawHex, 4);
						if (!buf) {
							this.log('error', `Invalid raw MIDI hex. Expected 4 bytes, e.g. "00 90 45 65". Got: ${rawHex}`);
							return;
						}

						sendOscMessage(path, [{ type: 'm', value: buf }]);
						return;
					}

					const portIdStr = String(event.options.portId ?? '0');
					const channelStr = String(event.options.channel ?? '1');
					const data1Str = String(event.options.data1 ?? '0');
					const data2Str = String(event.options.data2 ?? '0');
					const pitchStr = String(event.options.pitch ?? '0');

					const portId = clampInt(portIdStr, 0, 255);
					const channel = clampInt(channelStr, 1, 16);

					if (portId === null) {
						this.log('error', `Invalid MIDI Port ID (0-255): ${portIdStr}`);
						return;
					}
					if (channel === null) {
						this.log('error', `Invalid MIDI Channel (1-16): ${channelStr}`);
						return;
					}

					let statusBase;
					let data1 = 0;
					let data2 = 0;

					if (mode === 'noteon') statusBase = 0x90;
					else if (mode === 'noteoff') statusBase = 0x80;
					else if (mode === 'cc') statusBase = 0xb0;
					else if (mode === 'program') statusBase = 0xc0;
					else if (mode === 'polyaftertouch') statusBase = 0xa0;
					else if (mode === 'channelpressure') statusBase = 0xd0;
					else if (mode === 'pitchbend') statusBase = 0xe0;
					else {
						this.log('error', `Unknown MIDI mode: ${mode}`);
						return;
					}

					const status = statusBase | ((channel - 1) & 0x0f);

					if (mode === 'pitchbend') {
						// MIDI pitch bend is 14-bit: 0..16383, center 8192.
						const pitch = clampInt(pitchStr, -8192, 8191);
						if (pitch === null) {
							this.log('error', `Invalid Pitch Bend (-8192..8191): ${pitchStr}`);
							return;
						}
						const bend14 = pitch + 8192;
						data1 = bend14 & 0x7f; // LSB
						data2 = (bend14 >> 7) & 0x7f; // MSB
					} else {
						// data1 always present for these
						const d1 = clampInt(data1Str, 0, 127);
						if (d1 === null) {
							this.log('error', `Invalid Data 1 (0-127): ${data1Str}`);
							return;
						}
						data1 = d1;

						// data2 only for some message types
						if (mode === 'program' || mode === 'channelpressure') {
							data2 = 0;
						} else {
							const d2 = clampInt(data2Str, 0, 127);
							if (d2 === null) {
								this.log('error', `Invalid Data 2 (0-127): ${data2Str}`);
								return;
							}
							data2 = d2;
						}
					}

					const buf = Buffer.from([portId, status, data1, data2]);
					sendOscMessage(path, [{ type: 'm', value: buf }]);
				},
			},
		});
	}

	updateFeedbacks() {
		this.setFeedbackDefinitions({
			osc_feedback_int: {
				type: 'boolean',
				name: 'Listen for OSC messages (Integer)',
				description: 'Listen for OSC messages. Requires "Listen for Feedback" option to be enabled in OSC config.',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
					{
						type: 'number',
						label: 'Value',
						id: 'arguments',
						default: 1,
						min: -2147483648,
						max: 2147483647,
						asInteger: true,
					},
					{
						id: 'comparison',
						type: 'dropdown',
						label: 'Comparison',
						choices: [
							{ id: 'equal', label: '=' },
							{ id: 'greaterthan', label: '>' },
							{ id: 'lessthan', label: '<' },
							{ id: 'greaterthanequal', label: '>=' },
							{ id: 'lessthanequal', label: '<=' },
							{ id: 'notequal', label: '!=' },
						],
						default: 'equal',
					},
				],
				callback: async (feedback, context) => {
					const path = String(feedback.options.path ?? '');
					const targetValueStr = String(feedback.options.arguments ?? '');
					const comparison = feedback.options.comparison;

					this.log('debug', `Evaluating feedback ${feedback.id}.`);

					const targetValue = parseFloat(targetValueStr);
					if (isNaN(targetValue)) {
						this.log('warn', `Invalid target value: ${targetValueStr}`);
						return false;
					}

					if (this.onDataReceived.hasOwnProperty(path)) {
						const rx_args = this.onDataReceived[path];
						const receivedValue = parseFloat(rx_args[0].value);

						const comparisonResult = evaluateComparison(receivedValue, targetValue, comparison);

						this.log('debug', `Feedback ${feedback.id} comparison result: ${comparisonResult}`);
						return comparisonResult;
					} else {
						this.log('debug', `Feedback ${feedback.id} returned false! Path does not exist yet in dictionary.`);
						return false;
					}
				},
			},
			osc_feedback_float: {
				type: 'boolean',
				name: 'Listen for OSC messages (Float)',
				description: 'Listen for OSC messages. Requires "Listen for Feedback" option to be enabled in OSC config.',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
					{
						type: 'number',
						label: 'Value',
						id: 'arguments',
						default: 1,
						min: -3.4028235e38,
						max: 3.4028235e38,
					},
					{
						id: 'comparison',
						type: 'dropdown',
						label: 'Comparison',
						choices: [
							{ id: 'equal', label: '=' },
							{ id: 'greaterthan', label: '>' },
							{ id: 'lessthan', label: '<' },
							{ id: 'greaterthanequal', label: '>=' },
							{ id: 'lessthanequal', label: '<=' },
							{ id: 'notequal', label: '!=' },
						],
						default: 'equal',
					},
				],
				callback: async (feedback, context) => {
					const path = String(feedback.options.path ?? '');
					const targetValueStr = String(feedback.options.arguments ?? '');
					const comparison = feedback.options.comparison;

					this.log('debug', `Evaluating feedback ${feedback.id}.`);

					const targetValue = parseFloat(targetValueStr);
					if (isNaN(targetValue)) {
						this.log('warn', `Invalid target value: ${targetValueStr}`);
						return false;
					}

					if (this.onDataReceived.hasOwnProperty(path)) {
						const rx_args = this.onDataReceived[path];
						const receivedValue = parseFloat(rx_args[0].value);

						const comparisonResult = evaluateComparison(receivedValue, targetValue, comparison);

						this.log('debug', `Feedback ${feedback.id} comparison result: ${comparisonResult}`);
						return comparisonResult;
					} else {
						this.log('debug', `Feedback ${feedback.id} returned false! Path does not exist yet in dictionary.`);
						return false;
					}
				},
			},
			osc_feedback_bool: {
				type: 'boolean',
				name: 'Listen for OSC messages (Boolean)',
				description: 'Listen for OSC messages. Requires "Listen for Feedback" option to be enabled in OSC config.',
				options: [
					{
						type: 'static-text',
						label: 'Attention',
						value: 'The boolean type is non-standard and may only work with some receivers.',
						id: 'warning',
					},
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
					{
						type: 'checkbox',
						label: 'Value',
						id: 'arguments',
						default: false,
					},
					{
						id: 'comparison',
						type: 'dropdown',
						label: 'Comparison',
						choices: [
							{ id: 'equal', label: '=' },
							{ id: 'notequal', label: '!=' },
						],
						default: 'equal',
					},
				],
				callback: async (feedback, context) => {
					const path = String(feedback.options.path ?? '');
					const targetValue = feedback.options.arguments;
					const comparison = feedback.options.comparison;

					this.log('debug', `Evaluating feedback ${feedback.id}.`);

					if (this.onDataReceived.hasOwnProperty(path)) {
						const rx_args = this.onDataReceived[path];
						const receivedValue = rx_args[0].value === true ? true : false;

						const comparisonResult = evaluateComparison(receivedValue, targetValue, comparison);

						this.log('debug', `Feedback ${feedback.id} comparison result: ${comparisonResult}`);
						return comparisonResult;
					} else {
						this.log('debug', `Feedback ${feedback.id} returned false! Path does not exist yet in dictionary.`);
						return false;
					}
				},
			},
			osc_feedback_string: {
				type: 'boolean',
				name: 'Listen for OSC messages (String)',
				description: 'Listen for OSC messages. Requires "Listen for Feedback" option to be enabled in OSC config.',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
					{
						type: 'textinput',
						label: 'Value',
						id: 'arguments',
						default: 'my favorite string',
						useVariables: true,
					},
					{
						id: 'comparison',
						type: 'dropdown',
						label: 'Comparison',
						choices: [
							{ id: 'equal', label: '=' },
							{ id: 'notequal', label: '!=' },
						],
						default: 'equal',
					},
				],
				callback: async (feedback, context) => {
					const path = String(feedback.options.path ?? '');
					const targetValue = String(feedback.options.arguments ?? '');
					const comparison = feedback.options.comparison;

					this.log('debug', `Evaluating feedback ${feedback.id}.`);

					if (this.onDataReceived.hasOwnProperty(path)) {
						const rx_args = this.onDataReceived[path];

						if (typeof rx_args[0].value !== 'string') {
							this.log('warn', `Feedback ${feedback.id} received a non-string value: ${receivedValue}`);
							return false;
						}

						const receivedValue = String(rx_args[0].value);
						const comparisonResult = evaluateComparison(receivedValue, targetValue, comparison);

						this.log('debug', `Feedback ${feedback.id} comparison result: ${comparisonResult}`);
						return comparisonResult;
					} else {
						this.log('debug', `Feedback ${feedback.id} returned false! Path does not exist yet in dictionary.`);
						return false;
					}
				},
			},
			osc_feedback_midi: {
				type: 'boolean',
				name: 'Listen for OSC messages (OSC MIDI)',
				description:
					'Matches incoming OSC MIDI (type "m") messages by type/channel/data bytes. Requires "Listen for Feedback" enabled.',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/midiMessage',
						useVariables: true,
						minLength: 1,
					},
					{
						type: 'dropdown',
						label: 'Match Mode',
						id: 'matchMode',
						default: 'fields',
						disableAutoExpression: true,
						choices: [
							{ id: 'fields', label: 'Match by MIDI fields (recommended)' },
							{ id: 'raw', label: 'Match raw 4 bytes (hex)' },
						],
					},
					{
						type: 'dropdown',
						label: 'MIDI Type',
						id: 'midiType',
						default: 'any',
						choices: [
							{ id: 'any', label: 'Any' },
							{ id: 'noteon', label: 'Note On' },
							{ id: 'noteoff', label: 'Note Off' },
							{ id: 'cc', label: 'Control Change (CC)' },
							{ id: 'program', label: 'Program Change' },
							{ id: 'pitchbend', label: 'Pitch Bend' },
							{ id: 'polyaftertouch', label: 'Poly Aftertouch' },
							{ id: 'channelpressure', label: 'Channel Pressure' },
						],
						isVisibleExpression: "$(options:matchMode) === 'fields'",
					},
					{
						type: 'checkbox',
						label: 'Match Channel',
						id: 'matchChannel',
						default: true,
						disableAutoExpression: true,
						isVisibleExpression: "$(options:matchMode) === 'fields'",
					},
					{
						type: 'number',
						label: 'Channel (1-16)',
						id: 'channel',
						default: 1,
						min: 1,
						max: 16,
						asInteger: true,
						isVisibleExpression: "$(options:matchMode) === 'fields' && $(options:matchChannel) === true",
					},
					{
						type: 'checkbox',
						label: 'Match Data 1 (Note/CC/Program)',
						id: 'matchData1',
						default: false,
						disableAutoExpression: true,
						isVisibleExpression: "$(options:matchMode) === 'fields'",
					},
					{
						type: 'number',
						label: 'Data 1 (0-127)',
						id: 'data1',
						default: 69,
						min: 0,
						max: 127,
						asInteger: true,
						isVisibleExpression: "$(options:matchMode) === 'fields' && $(options:matchData1) === true",
					},
					{
						type: 'checkbox',
						label: 'Match Data 2 (Velocity/Value)',
						id: 'matchData2',
						default: false,
						disableAutoExpression: true,
						isVisibleExpression: "$(options:matchMode) === 'fields'",
					},
					{
						id: 'comparison',
						type: 'dropdown',
						label: 'Data 2 Comparison',
						choices: [
							{ id: 'equal', label: '=' },
							{ id: 'greaterthan', label: '>' },
							{ id: 'lessthan', label: '<' },
							{ id: 'greaterthanequal', label: '>=' },
							{ id: 'lessthanequal', label: '<=' },
							{ id: 'notequal', label: '!=' },
						],
						default: 'equal',
						isVisibleExpression: "$(options:matchMode) === 'fields' && $(options:matchData2) === true",
					},
					{
						type: 'number',
						label: 'Data 2 (0-127)',
						id: 'data2',
						default: 100,
						min: 0,
						max: 127,
						asInteger: true,
						isVisibleExpression: "$(options:matchMode) === 'fields' && $(options:matchData2) === true",
					},
					{
						type: 'textinput',
						label: 'Raw bytes (4 hex bytes, e.g. "00 90 45 65")',
						id: 'rawHex',
						default: '00 90 45 65',
						useVariables: true,
						isVisibleExpression: "$(options:matchMode) === 'raw'",
						description: 'Matches the full 4-byte OSC MIDI payload: portId status data1 data2.',
					},
				],
				callback: async (feedback, context) => {
					const path = String(feedback.options.path ?? '');
					const matchMode = feedback.options.matchMode;
					this.log('debug', `Evaluating feedback ${feedback.id}.`);

					if (!Object.prototype.hasOwnProperty.call(this.onDataReceived, path)) {
						return false;
					}

					const rx_args = this.onDataReceived[path];
					const v = rx_args?.[0]?.value;

					// We expect OSC MIDI arg value to be a Buffer/Uint8Array with 4 bytes.
					const buf = Buffer.isBuffer(v) ? v : v instanceof Uint8Array ? Buffer.from(v) : null;
					if (!buf || buf.length < 4) {
						return false;
					}

					if (matchMode === 'raw') {
						const rawHex = String(feedback.options.rawHex ?? '');
						const expected = parseHexBytes(rawHex, 4);
						if (!expected) {
							this.log('warn', `Invalid raw MIDI hex in feedback: ${rawHex}`);
							return false;
						}
						return buf.slice(0, 4).equals(expected);
					}

					// Field matching
					const portId = buf[0];
					const status = buf[1];
					const data1 = buf[2];
					const data2 = buf[3];

					const midiType = midiTypeFromStatus(status);
					const channel = (status & 0x0f) + 1;

					const wantedType = feedback.options.midiType || 'any';
					if (wantedType !== 'any' && wantedType !== midiType) {
						return false;
					}

					if (feedback.options.matchChannel === true) {
						const chanStr = String(feedback.options.channel ?? '1');
						const wantedChannel = clampInt(chanStr, 1, 16);
						if (wantedChannel === null) return false;
						if (channel !== wantedChannel) return false;
					}

					if (feedback.options.matchData1 === true) {
						const d1Str = String(feedback.options.data1 ?? '0');
						const wantedD1 = clampInt(d1Str, 0, 127);
						if (wantedD1 === null) return false;
						if (data1 !== wantedD1) return false;
					}

					if (feedback.options.matchData2 === true) {
						const d2Str = String(feedback.options.data2 ?? '0');
						const wantedD2 = clampInt(d2Str, 0, 127);
						if (wantedD2 === null) return false;

						const cmp = feedback.options.comparison || 'equal';
						return evaluateComparison(data2, wantedD2, cmp);
					}

					return true;
				},
			},
			osc_feedback_multi: {
				type: 'boolean',
				name: 'Listen for OSC messages (Multiple Arguments)',
				description: 'Listen for OSC messages. Requires "Listen for Feedback" option to be enabled in OSC config.',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
					{
						type: 'textinput',
						label: 'Arguments',
						id: 'arguments',
						default: '1 "test" 2.5',
						useVariables: true,
					},
					{
						id: 'comparison',
						type: 'dropdown',
						label: 'Comparison',
						choices: [
							{ id: 'equal', label: '=' },
							{ id: 'notequal', label: '!=' },
						],
						default: 'equal',
					},
				],
				callback: async (feedback, context) => {
					const path = String(feedback.options.path ?? '');
					let argsStr = String(feedback.options.arguments ?? '');
					const comparison = feedback.options.comparison;

					this.log('debug', `Evaluating feedback ${feedback.id}.`);

					const { args, error } = parseArguments(argsStr);
					if (error) {
						this.log('warn', error);
						return false;
					}

					if (this.onDataReceived.hasOwnProperty(path)) {
						const rx_args = this.onDataReceived[path];
						let comparisonResult = comparison === 'equal';
						for (let i = 0; i < args.length; i++) {
							comparisonResult = evaluateComparison(rx_args[i].value, args[i], comparison);
							if ((comparison === 'equal' && !comparisonResult) || (comparison === 'notequal' && comparisonResult)) {
								break;
							}
						}

						this.log('debug', `Feedback ${feedback.id} comparison result: ${comparisonResult}`);
						return comparisonResult;
					} else {
						this.log('debug', `Feedback ${feedback.id} returned false! Path does not exist yet in dictionary.`);
						return false;
					}
				},
			},
			osc_feedback_multi_specific: {
				type: 'boolean',
				name: 'Listen for OSC messages (Specific Arguments)',
				description: 'Listen for OSC messages. Requires "Listen for Feedback" option to be enabled in OSC config.',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
						minLength: 1,
					},
					{
						type: 'number',
						label: 'Argument Index (0 for first argument)',
						id: 'index',
						default: 0,
						min: 0,
						max: 1000,
						asInteger: true,
					},
					{
						type: 'textinput',
						label: 'Value',
						id: 'arguments',
						default: '1',
						useVariables: true,
					},
					{
						id: 'comparison',
						type: 'dropdown',
						label: 'Comparison',
						choices: [
							{ id: 'equal', label: '=' },
							{ id: 'notequal', label: '!=' },
							{ id: 'greaterthan', label: '>' },
							{ id: 'lessthan', label: '<' },
							{ id: 'greaterthanequal', label: '>=' },
							{ id: 'lessthanequal', label: '<=' },
							{ id: 'equal_string', label: '= as String' },
							{ id: 'notequal_string', label: '!= as String' },
						],
						default: 'equal',
						tooltip:
							'The "as String" comparisons compare the text of the value, use these for strings and booleans. The others compare numerically.',
					},
				],
				callback: async (feedback, context) => {
					const path = String(feedback.options.path ?? '');
					const index = feedback.options.index;
					const rawValue = feedback.options.arguments;
					const comparison = feedback.options.comparison;

					this.log('debug', `Evaluating feedback ${feedback.id}.`);

					if (!Object.prototype.hasOwnProperty.call(this.onDataReceived, path)) {
						this.log('debug', `Feedback ${feedback.id} returned false! Path does not exist yet in dictionary.`);
						return false;
					}

					const rx_args = this.onDataReceived[path];
					const receivedRaw = rx_args?.[index]?.value;

					// string comparison, with booleans normalised so that "TRUE" matches a received T
					if (comparison === 'equal_string' || comparison === 'notequal_string') {
						const toComparableString = (raw) => {
							if (typeof raw === 'boolean') return raw ? 'true' : 'false';
							const s = String(raw ?? '').trim();
							return /^(true|false)$/i.test(s) ? s.toLowerCase() : s;
						};

						const result = evaluateComparison(
							toComparableString(receivedRaw),
							toComparableString(rawValue),
							comparison === 'equal_string' ? 'equal' : 'notequal',
						);
						this.log('debug', `Feedback ${feedback.id} comparison result: ${result}`);
						return result;
					}

					// number comparison
					const target = String(rawValue ?? '').trim() === '' ? NaN : Number(rawValue);
					const received = Number(receivedRaw);
					if (!Number.isFinite(target) || !Number.isFinite(received)) {
						return false;
					}

					const result = evaluateComparison(received, target, comparison);
					this.log('debug', `Feedback ${feedback.id} comparison result: ${result}`);
					return result;
				},
			},
			osc_feedback_noargs: {
				type: 'boolean',
				name: 'Listen for OSC messages (No Arguments)',
				description: 'Listen for OSC messages. Requires "Listen for Feedback" option to be enabled in OSC config.',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
					},
				],
				callback: async (feedback, context) => {
					const path = String(feedback.options.path ?? '');
					this.log('debug', `Evaluating feedback ${feedback.id}.`);

					if (this.onDataReceived.hasOwnProperty(path) && this.onDataReceived[path].length > 0) {
						this.log('debug', `Feedback ${feedback.id} returned true!`);
						delete this.onDataReceived[path]; // Remove the path from the dictionary to create a debounce
						return true;
					} else {
						this.log('debug', `Feedback ${feedback.id} returned false! Path does not exist yet in dictionary.`);
						return false;
					}
				},
			},
			osc_feedback_value: {
				type: 'value',
				name: 'OSC message value',
				description:
					'The value of an argument from the latest OSC message received on a path, for use in local variables. Requires "Listen for Feedback" option to be enabled in OSC config.',
				options: [
					{
						type: 'textinput',
						label: 'OSC Path',
						id: 'path',
						default: '/osc/path',
						useVariables: true,
						minLength: 1,
					},
					{
						type: 'number',
						label: 'Argument Index (0 for first argument)',
						id: 'index',
						default: 0,
						min: 0,
						max: 1000,
						asInteger: true,
					},
				],
				callback: async (feedback) => {
					const path = String(feedback.options.path ?? '');
					const value = this.onDataReceived[path]?.[feedback.options.index]?.value;

					// Blobs and MIDI are bytes, which are not a valid value, so provide them as hex
					if (value instanceof Uint8Array) return Buffer.from(value).toString('hex');

					return value ?? null;
				},
			},
		});
	}

	updateVariables() {
		this.setVariableDefinitions({
			latest_received_timestamp: { name: 'Latest OSC message received timestamp' },
			latest_received_raw: { name: 'Latest OSC message received' },
			latest_received_path: { name: 'Latest OSC command received' },
			latest_received_client: { name: 'Latest OSC message received client (UDP only)' },
			latest_received_port: { name: 'Latest OSC message received port (UDP only)' },
			latest_received_args: { name: 'Latest OSC arguments received array.' },
			latest_sent_timestamp: { name: 'Latest OSC message sent timestamp' },
			latest_sent_raw: { name: 'Latest OSC message sent' },
			latest_sent_path: { name: 'Latest OSC command sent' },
			latest_sent_args: { name: 'Latest OSC arguments sent array.' },
		});
	}
}
