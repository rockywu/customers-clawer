import { boundedOperation } from '../../runner/bounded-operation.ts';

export function createWorkspaceRefresh(read: () => Promise<void | false>, {
	interval = 3000,
	timeout = 12000,
	onResult,
}: {
	interval?: number;
	timeout?: number;
	onResult: (error?: unknown) => void;
}) {
	let pending: Promise<void> | undefined;
	let request: Promise<void | false> | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	const controller = new AbortController();
	function run() {
		if (controller.signal.aborted || pending || request) return pending;
		clearTimeout(timer);
		request = Promise.resolve().then(read);
		const settle = () => {
			request = undefined;
			if (!pending && !controller.signal.aborted) void run();
		};
		void request.then(settle, settle);
		pending = boundedOperation(request, timeout, 'WORKSPACE_REFRESH_TIMEOUT', controller.signal)
			.then(result => { if (!controller.signal.aborted && result !== false) onResult(); },
				error => { if (!controller.signal.aborted) onResult(error ?? new Error('WORKSPACE_REFRESH_FAILED')); })
			.finally(() => {
				pending = undefined;
				if (!controller.signal.aborted && !request) timer = setTimeout(run, interval);
			});
		return pending;
	}
	function stop() {
		controller.abort();
		clearTimeout(timer);
	}
	return { run, stop, afterCurrent: () => pending ? pending.then(run) : run() };
}
