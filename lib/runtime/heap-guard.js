import v8 from 'node:v8';

const normalizeStrategy = value => value === 'off' || value === 'emergency' ? value : 'auto';

// 同一宿主下所有项目共享 V8 堆。只中止可重算的建议，不中断成员回合或更改项目运行态。
export function watchHeap({ diag, onChange, strategy = 'auto', read = () => v8.getHeapStatistics() }) {
	strategy = normalizeStrategy(strategy);
	// 小堆给已启动回合和宿主界面保留余量，按实际 V8 上限判断，不依赖平台名。
	const small = read().heap_size_limit <= 1536 * 1024 * 1024;
	const { pressure, emergency, recovery, interval } = small
		? { pressure:0.65, emergency:0.72, recovery:0.55, interval:2_000 }
		: { pressure:0.75, emergency:0.85, recovery:0.70, interval:5_000 };
	const recoverAt = () => strategy === 'auto' ? recovery : 0.70;
	let active = false;
	let high = 0;
	let low = 0;
	let suggestions = new AbortController();
	const sample = (reason = 'timer') => {
		if (strategy === 'off' && !active) return;
		const { used_heap_size: used, heap_size_limit: limit } = read();
		const ratio = used / limit;
		const automatic = strategy === 'auto';
		let pause = strategy !== 'off' && ratio >= (automatic ? emergency : 0.85);
		// 高频派发只判断紧急线，不作为定时样本计数，也不能提前解除暂停。
		if (reason !== 'start' && strategy !== 'off') {
			high = automatic && ratio >= pressure ? high + 1 : 0;
			low = ratio <= recoverAt() ? low + 1 : 0;
			// 切换策略时按新阈值立即重判，不沿用上个策略的暂停状态。
			if (active && reason === 'timer') pause = low < 3;
			else if (high >= 2) pause = true;
		}
		if (active === pause) return;
		active = pause;
		high = low = 0;
		if (active) suggestions.abort();
		else suggestions = new AbortController();
		diag.append({ ev: active ? 'heap.pressure' : 'heap.recovered', used, limit, strategy });
		onChange(active);
	};
	const timer = setInterval(sample, interval);
	timer.unref?.();
	return {
		get active() { return active; },
		get usage() {
			if (!active) return null;
			const { used_heap_size:used, heap_size_limit:limit } = read();
			return { percent:Math.round(used/limit*1000)/10, used:Math.round(used/1048576), limit:Math.round(limit/1048576), recovery:Math.round(recoverAt()*100) };
		},
		get signal() { return suggestions.signal; },
		get strategy() { return strategy; },
		setStrategy(next) {
			next = normalizeStrategy(next);
			if (strategy === next) return;
			strategy = next;
			high = low = 0;
			sample('strategy');
		},
		sample() { sample(); },
		checkBeforeStart() {
			if (!active) sample('start');
			return !active;
		},
		dispose() { clearInterval(timer); suggestions.abort(); },
	};
}
