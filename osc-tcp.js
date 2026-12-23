import { OscTcpPort } from '@companion-app/osc';
import { OSCClientBase, OSC_OPTIONS } from './osc-client.js';

/** OSC 1.1 over TCP, with SLIP framing */
export class OSCTCPClient extends OSCClientBase {
	constructor(root, host, port, listen) {
		super(root, listen);
		this.host = host;
		this.port = port;
	}

	get name() {
		return 'TCP';
	}

	createPort() {
		return new OscTcpPort({ ...OSC_OPTIONS, address: this.host, port: Number(this.port), framing: 'slip' });
	}

	describeReady() {
		return `Connected to OSC Server ${this.host}:${this.port}`;
	}
}
