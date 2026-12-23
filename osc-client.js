import { onMessageReceived } from './osc-feedback.js';

// Devices don't all follow the OSC rule that addresses start with '/', so accept any address, as osc did
export const OSC_OPTIONS = { lenientAddresses: true };

/**
 * The shared behaviour of the OSC clients. A subclass implements createPort(), returning an unopened port from
 * @companion-app/osc, and may implement setupPort(port) to listen for more of its events.
 */
export class OSCClientBase {
	constructor(root, listen) {
		this.root = root;
		this.listen = listen;
		/** The port from @companion-app/osc, while open */
		this.oscPort = null;
		this.connected = false;
		this.connecting = null;
	}

	/** A name for the transport, for log messages */
	get name() {
		return 'OSC';
	}

	createPort() {
		throw new Error('createPort is not implemented');
	}

	setupPort(_port) {}

	openConnection() {
		if (this.connected) {
			this.root.log('info', `${this.name} connection is already open`);
			return Promise.resolve();
		}
		if (this.connecting) return this.connecting;

		this.connecting = new Promise((resolve, reject) => {
			this.root.updateStatus('connecting');

			let port;
			try {
				port = this.createPort();
			} catch (err) {
				this.root.updateStatus('connection_failure');
				reject(err);
				return;
			}
			this.oscPort = port;

			port.on('ready', () => {
				if (this.oscPort !== port) return;
				this.connected = true;
				this.root.updateStatus('ok');
				this.root.log('info', this.describeReady());
				resolve();
			});

			// Always listened for, as an unhandled error event would crash the module
			port.on('error', (err) => {
				if (this.oscPort !== port) return;
				this.root.log('warn', `${this.name} error: ${err.message}`);

				// After connecting, a TCP close follows a socket error, and UDP errors are not fatal
				if (!this.connected) {
					this.oscPort = null;
					port.close();
					this.root.updateStatus('connection_failure', err.message);
					reject(new Error(`${this.name} error: ${err.message}`));
				}
			});

			port.on('close', () => {
				if (this.oscPort !== port) return;
				this.oscPort = null;
				if (this.connected) {
					this.connected = false;
					this.root.log('info', `${this.name} connection closed`);
					this.root.updateStatus('disconnected');
				}
			});

			port.on('decodeError', (err) => {
				this.root.log('warn', `Received malformed OSC data: ${err.message}`);
			});

			port.on('message', (message) => {
				if (this.listen) onMessageReceived(this.root, message);
			});

			this.setupPort(port);
			port.open();
		}).finally(() => {
			this.connecting = null;
		});

		return this.connecting;
	}

	describeReady() {
		return `${this.name} connection open`;
	}

	closeConnection() {
		const port = this.oscPort;
		if (!port) {
			this.root.log('debug', `No ${this.name} connection to close`);
			return Promise.resolve();
		}

		this.oscPort = null;
		this.connected = false;
		port.close();

		if (this.listen) {
			this.root.updateStatus('disconnected');
		}

		this.root.log('info', `${this.name} connection closed manually`);
		return Promise.resolve();
	}

	async sendCommand(command, args = []) {
		if (!this.connected) {
			this.root.log('info', `No open ${this.name} connection. Opening connection now...`);
			await this.openConnection();
		}

		// Rejects if the packet is invalid or can't be sent, without an error event
		await this.oscPort.sendAsync({ address: command, args });

		this.root.log('debug', `Sent command: ${command} with args: ${JSON.stringify(args)}`);

		const values = args.map((arg) => arg.value);
		this.root.setVariableValues({
			latest_sent_raw: `${command} ${values.join(' ')}`.trim(),
			latest_sent_path: command,
			latest_sent_args: values.length ? values : undefined,
			latest_sent_timestamp: Date.now(),
		});
	}

	isConnected() {
		return this.connected;
	}
}
