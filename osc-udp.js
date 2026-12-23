import net from 'node:net';
import { OscUdpPort } from '@companion-app/osc';
import { OSCClientBase, OSC_OPTIONS } from './osc-client.js';

export class OSCUDPClient extends OSCClientBase {
	constructor(root, host, remotePort, localPort, listen) {
		super(root, listen);
		this.host = host;
		this.remotePort = remotePort;
		this.localPort = localPort;
	}

	get name() {
		return 'UDP';
	}

	createPort() {
		// If listening, bind to localPort => fixed source port for replies.
		// (Devices that "reply to sender" will send back to this port.)
		// Otherwise bind to any free port, as is valid for sending-only use cases.
		let localPort = 0;
		if (this.listen) {
			localPort = Number(this.localPort);
			if (!Number.isInteger(localPort) || localPort <= 0 || localPort > 65535) {
				throw new Error('localPort must be a valid UDP port (1-65535) when listen=true');
			}
		}

		return new OscUdpPort({
			...OSC_OPTIONS,
			localAddress: net.isIPv6(this.host) ? '::' : '0.0.0.0',
			localPort,
			reuseAddr: true,
			// Send to REMOTE destination port (remotePort), NOT the bound localPort
			remoteAddress: this.host,
			remotePort: Number(this.remotePort),
		});
	}

	setupPort(port) {
		port.on('data', (_data, rinfo) => {
			this.root.log('debug', `Received UDP message from ${rinfo.address}:${rinfo.port}`);

			this.root.setVariableValues({
				latest_received_client: rinfo.address,
				latest_received_port: rinfo.port,
			});
		});
	}

	describeReady() {
		const port = this.oscPort?.socket?.address()?.port;
		return this.listen
			? `Listening for OSC messages on port ${port} (fixed source port)`
			: `UDP socket opened (ephemeral source port ${port})`;
	}
}
