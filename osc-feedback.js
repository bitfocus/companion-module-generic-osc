/** Values which can't be sent to Companion as they are, such as int64s (h), which are read as bigints */
function normaliseArgument(arg) {
	if (typeof arg.value === 'bigint') {
		const asNumber = Number(arg.value);
		return { ...arg, value: Number.isSafeInteger(asNumber) ? asNumber : arg.value.toString() };
	}
	return arg;
}

/** Handles an OSC message received, whether on its own or in a bundle */
function onMessageReceived(root, message) {
	try {
		const args = message.args.map(normaliseArgument);
		const values = args.map((arg) => arg.value);

		// A message without arguments is stored with a null argument, so that the feedbacks see it arrive
		root.onDataReceived[message.address] = args.length ? args : [{ type: 'i', value: null }];

		root.log('debug', `OSC message: ${message.address}, args: ${args.length ? JSON.stringify(args) : 'Null'}`);

		root.checkAllFeedbacks();

		//Update Variables
		root.setVariableValues({
			latest_received_raw: `${message.address} ${values.join(' ')}`.trim(),
			latest_received_path: message.address,
			latest_received_args: values.length ? values : undefined,
			latest_received_timestamp: Date.now(),
		});
	} catch (err) {
		root.log('error', `Error handling incoming message: ${err.message}`);
	}
}

export { onMessageReceived };
