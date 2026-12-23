import { OscTcpPort } from '@companion-app/osc';
import { OSCClientBase, OSC_OPTIONS } from './osc-client.js';

/** OSC over TCP, with no framing. Several packets arriving in one chunk are each read. */
export class OSCRawClient extends OSCClientBase {
	constructor(root, host, port, listen) {
		super(root, listen);
		this.host = host;
		this.port = port;
	}

	get name() {
		return 'TCP Raw';
	}

	createPort() {
		return new OscTcpPort({ ...OSC_OPTIONS, address: this.host, port: Number(this.port), framing: 'none' });
	}

	describeReady() {
		return `Connected to OSC Server ${this.host}:${this.port}`;
	}
}
